use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    pub client_path: String,
    pub port: String,
    pub baud: Option<u32>,
    pub extra_args: String,
    pub use_mock: bool,
    pub language: String,
    pub theme: String,
    pub command_timeout_secs: u64,
    pub incognito: bool,
    pub wait_for_port: bool,
    pub auto_refresh_catalog: bool,
    pub expert_mode: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            client_path: String::new(),
            port: String::new(),
            baud: None,
            extra_args: String::new(),
            use_mock: false,
            language: "ru".into(),
            theme: "dark".into(),
            command_timeout_secs: 300,
            incognito: true,
            wait_for_port: false,
            auto_refresh_catalog: true,
            expert_mode: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortInfo {
    pub name: String,
    pub description: String,
    pub vid: Option<u16>,
    pub pid: Option<u16>,
    pub serial_number: Option<String>,
    pub manufacturer: Option<String>,
    pub product: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommandNode {
    pub path: String,
    pub name: String,
    pub category: String,
    pub description: String,
    pub offline: bool,
    pub is_group: bool,
    pub help: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogResult {
    pub commands: Vec<CommandNode>,
    pub source: String,
    pub generated_at: String,
    pub client_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Operation {
    pub id: i64,
    pub kind: String,
    pub command: String,
    pub status: String,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub duration_ms: Option<i64>,
    pub result: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DictionaryInfo {
    pub id: i64,
    pub name: String,
    pub source: String,
    pub path: String,
    pub key_count: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DictionaryContent {
    pub info: DictionaryInfo,
    pub keys: Vec<String>,
    pub total: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteDictionary {
    pub name: String,
    pub size: u64,
    pub download_url: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DumpFile {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub modified: String,
    pub extension: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Card {
    pub id: i64,
    pub name: String,
    pub uid: String,
    pub kind: String,
    pub notes: String,
    pub dump_path: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionState {
    pub status: String,
    pub message: String,
    pub port: String,
    pub client_path: String,
    pub mock: bool,
    pub started_at: String,
}
