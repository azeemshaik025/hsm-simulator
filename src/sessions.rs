use serde::{Deserialize, Serialize};
use std::io;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

// NOTE: This path is relative. The binary must be run from the project root
// for session persistence to work correctly.
const DEFAULT_SESSIONS_FILE: &str = "sessions.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum SessionStatus {
    Active,
    Recoverable,
    Recovered,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Session {
    pub id: u64,
    pub status: SessionStatus,
    pub public_key: String,
    pub internal_key: String,
    pub control_block: String,
    pub script_hex: String,
    pub created_at: String,
    /// When true, this session was created for an EVM-only config (no Bitcoin Taproot data).
    #[serde(default)]
    pub evm_only: bool,
    /// HSM Ethereum address at session creation (EVM-only sessions only).
    #[serde(default)]
    pub evm_address: Option<String>,
}

pub struct SessionStore {
    path: PathBuf,
    /// Guards all file I/O to prevent concurrent reads/writes from corrupting
    /// the JSON on disk.
    io_lock: Mutex<()>,
}

impl Default for SessionStore {
    fn default() -> Self {
        Self::new()
    }
}

impl SessionStore {
    pub fn new() -> Self {
        Self {
            path: PathBuf::from(DEFAULT_SESSIONS_FILE),
            io_lock: Mutex::new(()),
        }
    }

    pub fn with_path(path: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            io_lock: Mutex::new(()),
        }
    }

    fn lock_io(&self) -> Result<MutexGuard<'_, ()>, Box<dyn std::error::Error>> {
        self.io_lock
            .lock()
            .map_err(|_| io::Error::other("Session store lock poisoned").into())
    }

    pub fn load_all(&self) -> Result<Vec<Session>, Box<dyn std::error::Error>> {
        let _guard = self.lock_io()?;
        self.load_all_locked()
    }

    /// Inner load that assumes the caller already holds `io_lock`.
    fn load_all_locked(&self) -> Result<Vec<Session>, Box<dyn std::error::Error>> {
        if !self.path.exists() {
            return Ok(vec![]);
        }
        let content = std::fs::read_to_string(&self.path)?;
        if content.trim().is_empty() {
            return Ok(vec![]);
        }
        let sessions: Vec<Session> = serde_json::from_str(&content)?;
        Ok(sessions)
    }

    /// Atomically write `sessions` by writing to a temp file first, then renaming.
    /// Assumes the caller already holds `io_lock`.
    fn save_all_locked(&self, sessions: &[Session]) -> Result<(), Box<dyn std::error::Error>> {
        let content = serde_json::to_string_pretty(sessions)?;
        // Write to a sibling temp file then rename for an atomic update.
        let tmp_path = self.path.with_extension("json.tmp");
        std::fs::write(&tmp_path, &content)?;
        std::fs::rename(&tmp_path, &self.path)?;
        Ok(())
    }

    /// Mark any active session as recoverable, then create a new active session.
    /// Any previously-recoverable sessions are removed so there is at most one
    /// recoverable session at any time (the most recently displaced active session).
    pub fn create_session(
        &self,
        public_key: String,
        internal_key: String,
        control_block: String,
        script_hex: String,
        evm_only: bool,
        evm_address: Option<String>,
    ) -> Result<Session, Box<dyn std::error::Error>> {
        let _guard = self.lock_io()?;
        let mut sessions = self.load_all_locked()?;

        // Trim all existing Recoverable sessions — only the newly displaced one survives
        sessions.retain(|s| s.status != SessionStatus::Recoverable);

        for session in sessions.iter_mut() {
            if session.status == SessionStatus::Active {
                session.status = SessionStatus::Recoverable;
            }
        }

        let next_id = sessions.iter().map(|s| s.id).max().unwrap_or(0) + 1;

        let session = Session {
            id: next_id,
            status: SessionStatus::Active,
            public_key,
            internal_key,
            control_block,
            script_hex,
            created_at: chrono::Utc::now().to_rfc3339(),
            evm_only,
            evm_address,
        };

        sessions.push(session.clone());
        self.save_all_locked(&sessions)?;

        Ok(session)
    }

    pub fn get_session(&self, id: u64) -> Result<Option<Session>, Box<dyn std::error::Error>> {
        let _guard = self.lock_io()?;
        let sessions = self.load_all_locked()?;
        Ok(sessions.into_iter().find(|s| s.id == id))
    }

    pub fn mark_recovered(&self, id: u64) -> Result<bool, Box<dyn std::error::Error>> {
        let _guard = self.lock_io()?;
        let mut sessions = self.load_all_locked()?;
        let mut found = false;

        for session in sessions.iter_mut() {
            if session.id == id && session.status == SessionStatus::Recoverable {
                session.status = SessionStatus::Recovered;
                found = true;
                break;
            }
        }

        if found {
            self.save_all_locked(&sessions)?;
        }

        Ok(found)
    }

    pub fn get_recoverable_session(&self) -> Result<Option<Session>, Box<dyn std::error::Error>> {
        let _guard = self.lock_io()?;
        let sessions = self.load_all_locked()?;
        Ok(sessions
            .into_iter()
            .find(|s| s.status == SessionStatus::Recoverable))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::NamedTempFile;

    fn test_store() -> (SessionStore, NamedTempFile) {
        let file = NamedTempFile::new().unwrap();
        let store = SessionStore::with_path(file.path());
        // Remove the file so load_all returns empty (not an error from empty content).
        // We still return `file` to keep the NamedTempFile drop guard alive — if it
        // drops here, the destructor tries to delete the already-absent file (harmless
        // but confusing). Callers must bind it as `_file` to keep it alive.
        std::fs::remove_file(file.path()).ok();
        (store, file)
    }

    #[test]
    fn test_load_empty() {
        let (store, _file) = test_store();
        let sessions = store.load_all().unwrap();
        assert!(sessions.is_empty());
    }

    #[test]
    fn test_create_session() {
        let (store, _file) = test_store();
        let session = store
            .create_session(
                "pub1".into(),
                "int1".into(),
                "cb1".into(),
                "sc1".into(),
                false,
                None,
            )
            .unwrap();

        assert_eq!(session.id, 1);
        assert_eq!(session.status, SessionStatus::Active);
        assert_eq!(session.public_key, "pub1");
    }

    #[test]
    fn test_create_second_session_marks_first_recoverable() {
        let (store, _file) = test_store();
        store
            .create_session(
                "pub1".into(),
                "int1".into(),
                "cb1".into(),
                "sc1".into(),
                false,
                None,
            )
            .unwrap();
        store
            .create_session(
                "pub2".into(),
                "int2".into(),
                "cb2".into(),
                "sc2".into(),
                false,
                None,
            )
            .unwrap();

        let sessions = store.load_all().unwrap();
        assert_eq!(sessions.len(), 2);
        let s1 = sessions.iter().find(|s| s.id == 1).unwrap();
        let s2 = sessions.iter().find(|s| s.id == 2).unwrap();
        assert_eq!(s1.status, SessionStatus::Recoverable);
        assert_eq!(s2.status, SessionStatus::Active);
    }

    #[test]
    fn test_get_session() {
        let (store, _file) = test_store();
        store
            .create_session(
                "pub1".into(),
                "int1".into(),
                "cb1".into(),
                "sc1".into(),
                false,
                None,
            )
            .unwrap();

        assert!(store.get_session(1).unwrap().is_some());
        assert!(store.get_session(99).unwrap().is_none());
    }

    #[test]
    fn test_mark_recovered() {
        let (store, _file) = test_store();
        store
            .create_session(
                "pub1".into(),
                "int1".into(),
                "cb1".into(),
                "sc1".into(),
                false,
                None,
            )
            .unwrap();
        // Create second session so first becomes recoverable
        store
            .create_session(
                "pub2".into(),
                "int2".into(),
                "cb2".into(),
                "sc2".into(),
                false,
                None,
            )
            .unwrap();

        assert!(store.mark_recovered(1).unwrap());

        let session = store.get_session(1).unwrap().unwrap();
        assert_eq!(session.status, SessionStatus::Recovered);
    }

    #[test]
    fn test_mark_recovered_active_session_fails() {
        let (store, _file) = test_store();
        store
            .create_session(
                "pub1".into(),
                "int1".into(),
                "cb1".into(),
                "sc1".into(),
                false,
                None,
            )
            .unwrap();

        // Can't recover an active session
        assert!(!store.mark_recovered(1).unwrap());
    }

    #[test]
    fn test_mark_recovered_nonexistent_fails() {
        let (store, _file) = test_store();
        assert!(!store.mark_recovered(99).unwrap());
    }

    #[test]
    fn test_only_one_recoverable_after_multiple_sessions() {
        let (store, _file) = test_store();
        store
            .create_session("a".into(), "b".into(), "c".into(), "d".into(), false, None)
            .unwrap();
        store
            .create_session("e".into(), "f".into(), "g".into(), "h".into(), false, None)
            .unwrap();
        store
            .create_session("i".into(), "j".into(), "k".into(), "l".into(), false, None)
            .unwrap();

        let sessions = store.load_all().unwrap();
        let recoverables: Vec<_> = sessions
            .iter()
            .filter(|s| s.status == SessionStatus::Recoverable)
            .collect();
        assert_eq!(
            recoverables.len(),
            1,
            "should have exactly one recoverable session"
        );
        assert_eq!(
            recoverables[0].id, 2,
            "recoverable should be the second-to-last session"
        );
    }

    #[test]
    fn test_get_recoverable_session_none() {
        let (store, _file) = test_store();
        store
            .create_session("a".into(), "b".into(), "c".into(), "d".into(), false, None)
            .unwrap();
        assert!(store.get_recoverable_session().unwrap().is_none());
    }

    #[test]
    fn test_get_recoverable_session_some() {
        let (store, _file) = test_store();
        store
            .create_session("a".into(), "b".into(), "c".into(), "d".into(), false, None)
            .unwrap();
        store
            .create_session("e".into(), "f".into(), "g".into(), "h".into(), false, None)
            .unwrap();
        let session = store
            .get_recoverable_session()
            .unwrap()
            .expect("expected a recoverable session");
        assert_eq!(session.status, SessionStatus::Recoverable);
    }

    #[test]
    fn test_increments_ids() {
        let (store, _file) = test_store();
        let s1 = store
            .create_session("a".into(), "b".into(), "c".into(), "d".into(), false, None)
            .unwrap();
        let s2 = store
            .create_session("e".into(), "f".into(), "g".into(), "h".into(), false, None)
            .unwrap();
        let s3 = store
            .create_session("i".into(), "j".into(), "k".into(), "l".into(), false, None)
            .unwrap();

        assert_eq!(s1.id, 1);
        assert_eq!(s2.id, 2);
        assert_eq!(s3.id, 3);
    }

    #[test]
    fn test_create_evm_only_session() {
        let (store, _file) = test_store();
        let session = store
            .create_session(
                String::new(),
                String::new(),
                String::new(),
                String::new(),
                true,
                Some("0xabc".into()),
            )
            .unwrap();
        assert!(session.evm_only);
        assert_eq!(session.evm_address.as_deref(), Some("0xabc"));
    }
}
