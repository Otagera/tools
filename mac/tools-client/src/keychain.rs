//! The token lives in the login keychain, readable only by this app.

use security_framework::passwords::{
    delete_generic_password, get_generic_password, set_generic_password,
};

use crate::api::{Error, Result};

const ACCOUNT: &str = "tools";
const NOT_FOUND: i32 = -25300;

fn failed(e: security_framework::base::Error) -> Error {
    Error::Local(format!("The keychain refused: {e}"))
}

pub fn load_token(service: &str) -> Result<Option<String>> {
    match get_generic_password(service, ACCOUNT) {
        Ok(bytes) => String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| Error::Local("The saved token is damaged.".into())),
        Err(e) if e.code() == NOT_FOUND => Ok(None),
        Err(e) => Err(failed(e)),
    }
}

pub fn save_token(service: &str, token: &str) -> Result<()> {
    set_generic_password(service, ACCOUNT, token.trim().as_bytes()).map_err(failed)
}

pub fn delete_token(service: &str) -> Result<()> {
    match delete_generic_password(service, ACCOUNT) {
        Err(e) if e.code() != NOT_FOUND => Err(failed(e)),
        _ => Ok(()),
    }
}
