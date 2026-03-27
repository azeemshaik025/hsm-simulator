use bitcoin::{
    opcodes::all::{OP_CHECKSIG, OP_CHECKSIGADD, OP_GREATERTHANOREQUAL},
    script::Builder,
};
use bitcoin::{ScriptBuf, XOnlyPublicKey};

pub fn create_multisig_script(admin_keys: &[XOnlyPublicKey], required_keys: usize) -> ScriptBuf {
    let mut builder = Builder::new();

    for (i, key) in admin_keys.iter().enumerate() {
        builder = builder.push_x_only_key(key);
        if i == 0 {
            builder = builder.push_opcode(OP_CHECKSIG);
        } else {
            builder = builder.push_opcode(OP_CHECKSIGADD);
        }
    }

    builder
        .push_int(required_keys as i64)
        .push_opcode(OP_GREATERTHANOREQUAL)
        .into_script()
}

#[cfg(test)]
mod tests {
    use super::*;
    use bitcoin::key::Keypair;
    use bitcoin::secp256k1::Secp256k1;
    use secp256k1::rand::rngs::OsRng;

    #[test]
    fn test_create_multisig_script() {
        let secp = Secp256k1::new();
        let key1 = Keypair::new(&secp, &mut OsRng).x_only_public_key().0;
        let key2 = Keypair::new(&secp, &mut OsRng).x_only_public_key().0;

        let admin_keys = vec![key1, key2];
        let script = create_multisig_script(&admin_keys, 2);
        assert!(!script.is_empty());
    }
}
