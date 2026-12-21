use serde::{de::Error, Deserialize, Deserializer, Serialize};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceJoinRequest {
    #[serde(deserialize_with = "read_code")]
    pub code: String,
    #[serde(deserialize_with = "read_device_name")]
    pub device_name: String,
}

impl DeviceJoinRequest {
    pub fn new(code: &str, device_name: &str) -> Result<Self, &'static str> {
        validate_code(code)?;
        validate_name(device_name)?;
        Ok(Self {
            code: code.to_owned(),
            device_name: device_name.to_owned(),
        })
    }
}

// TypeScript の String.length と同じ UTF-16 コード単位で数える。
fn validate_code(code: &str) -> Result<(), &'static str> {
    if !(1..=128).contains(&code.encode_utf16().count()) {
        return Err("招待コードは1～128文字で入力してください。");
    }
    Ok(())
}

fn validate_name(name: &str) -> Result<(), &'static str> {
    if !(1..=100).contains(&name.encode_utf16().count()) {
        return Err("端末名は1～100文字で入力してください。");
    }
    Ok(())
}

fn read_code<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    let code = String::deserialize(d)?;
    validate_code(&code).map_err(D::Error::custom)?;
    Ok(code)
}

fn read_device_name<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    let name = String::deserialize(d)?;
    validate_name(&name).map_err(D::Error::custom)?;
    Ok(name)
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceJoinResponse {
    #[serde(deserialize_with = "read_device_id")]
    pub device_id: String,
    #[serde(deserialize_with = "read_device_token")]
    pub device_token: String,
}

fn read_device_id<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    let id = String::deserialize(d)?;
    if id.trim().is_empty() || id.chars().any(char::is_control) {
        return Err(D::Error::custom("端末 ID が不正です。"));
    }
    Ok(id)
}

fn read_device_token<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    let token = String::deserialize(d)?;
    if !(16..=256).contains(&token.len()) || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(D::Error::custom("端末トークンが不正です。"));
    }
    Ok(token)
}
