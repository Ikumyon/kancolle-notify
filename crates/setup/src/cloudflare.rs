use reqwest::multipart::{Form, Part};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;

const CF_API_BASE: &str = "https://api.cloudflare.com/client/v4";
const WORKER_NAME: &str = "kancolle-notify";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CfAccount {
    pub id: String,
    pub name: String,
}

#[derive(Deserialize)]
struct CfResponse<T> {
    success: bool,
    result: Option<T>,
    errors: Option<Vec<CfError>>,
}

#[derive(Deserialize)]
struct CfError {
    message: String,
}

fn format_cf_errors(errors: Option<Vec<CfError>>) -> String {
    errors
        .unwrap_or_default()
        .into_iter()
        .map(|e| e.message)
        .collect::<Vec<_>>()
        .join("; ")
}

pub async fn list_accounts(client: &Client, api_token: &str) -> Result<Vec<CfAccount>, String> {
    let res = client
        .get(format!("{CF_API_BASE}/accounts"))
        .bearer_auth(api_token)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let body: CfResponse<Vec<CfAccount>> = res.json().await.map_err(|e| e.to_string())?;
    if !body.success {
        return Err(format_cf_errors(body.errors));
    }
    Ok(body.result.unwrap_or_default())
}

pub async fn ensure_workers_subdomain(
    client: &Client,
    api_token: &str,
    account_id: &str,
) -> Result<String, String> {
    let url = format!("{CF_API_BASE}/accounts/{account_id}/workers/subdomain");
    let res = client
        .get(&url)
        .bearer_auth(api_token)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let body: CfResponse<Value> = res.json().await.map_err(|e| e.to_string())?;
    if body.success {
        if let Some(sub) = body.result.and_then(|r| r["subdomain"].as_str().map(|s| s.to_string())) {
            return Ok(sub);
        }
    }
    Err("workers.dev サブドメインが未設定です。Cloudflare ダッシュボードで一度 workers.dev を有効化してください".to_string())
}

pub async fn deploy_worker_bundle(
    client: &Client,
    api_token: &str,
    account_id: &str,
    worker_js: Vec<u8>,
) -> Result<String, String> {
    let metadata = serde_json::json!({
        "main_module": "index.js",
        "compatibility_date": "2026-09-09",
        "bindings": [
            {
                "type": "durable_object_namespace",
                "name": "OWNER_DO",
                "class_name": "OwnerDurableObject"
            }
        ],
        "migrations": {
            "new_tag": "v1",
            "new_sqlite_classes": ["OwnerDurableObject"]
        }
    });

    let form = Form::new()
        .part(
            "metadata",
            Part::text(metadata.to_string())
                .mime_str("application/json")
                .map_err(|e| e.to_string())?,
        )
        .part(
            "index.js",
            Part::bytes(worker_js)
                .file_name("index.js")
                .mime_str("application/javascript+module")
                .map_err(|e| e.to_string())?,
        );

    let url = format!("{CF_API_BASE}/accounts/{account_id}/workers/scripts/{WORKER_NAME}");
    let res = client
        .put(&url)
        .bearer_auth(api_token)
        .multipart(form)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let body: CfResponse<Value> = res.json().await.map_err(|e| e.to_string())?;
    if !body.success {
        return Err(format!("Worker デプロイ失敗: {}", format_cf_errors(body.errors)));
    }

    let _ = client
        .post(format!("{url}/subdomain"))
        .bearer_auth(api_token)
        .json(&serde_json::json!({ "enabled": true }))
        .send()
        .await;

    let sub = ensure_workers_subdomain(client, api_token, account_id).await?;
    Ok(format!("https://{WORKER_NAME}.{sub}.workers.dev"))
}

pub async fn put_worker_secret(
    client: &Client,
    api_token: &str,
    account_id: &str,
    name: &str,
    text: &str,
) -> Result<(), String> {
    let url = format!("{CF_API_BASE}/accounts/{account_id}/workers/scripts/{WORKER_NAME}/secrets");
    let res = client
        .put(&url)
        .bearer_auth(api_token)
        .json(&serde_json::json!({
            "name": name,
            "text": text,
            "type": "secret_text"
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let body: CfResponse<Value> = res.json().await.map_err(|e| e.to_string())?;
    if !body.success {
        return Err(format!("Secret {name} 設定失敗: {}", format_cf_errors(body.errors)));
    }
    Ok(())
}

pub async fn delete_worker(
    client: &Client,
    api_token: &str,
    account_id: &str,
) -> Result<(), String> {
    let url = format!("{CF_API_BASE}/accounts/{account_id}/workers/scripts/{WORKER_NAME}");
    let res = client
        .delete(&url)
        .bearer_auth(api_token)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if res.status().as_u16() == 404 {
        return Ok(());
    }
    let body: CfResponse<Value> = res.json().await.map_err(|e| e.to_string())?;
    if !body.success {
        return Err(format!("Worker 削除失敗: {}", format_cf_errors(body.errors)));
    }
    Ok(())
}
