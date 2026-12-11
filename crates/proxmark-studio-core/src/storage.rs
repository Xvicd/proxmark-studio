use std::path::Path;

use crate::clock;
use rusqlite::{params, Connection, OptionalExtension};
use thiserror::Error;

use crate::models::{AppSettings, Card, DictionaryInfo, Operation};
use crate::recipes::Recipe;

#[derive(Debug, Error)]
pub enum StorageError {
    #[error("sqlite: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("json: {0}")]
    Json(#[from] serde_json::Error),
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
}

pub struct Storage {
    conn: Connection,
}

impl Storage {
    pub fn open(path: &Path) -> Result<Self, StorageError> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        let storage = Self { conn };
        storage.init()?;
        Ok(storage)
    }

    pub fn open_in_memory() -> Result<Self, StorageError> {
        let conn = Connection::open_in_memory()?;
        let storage = Self { conn };
        storage.init()?;
        Ok(storage)
    }

    fn init(&self) -> Result<(), StorageError> {
        self.conn.execute_batch(
            r#"
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;
            PRAGMA synchronous = NORMAL;

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS operations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                kind TEXT NOT NULL,
                command TEXT NOT NULL,
                status TEXT NOT NULL,
                started_at TEXT NOT NULL,
                started_ms INTEGER NOT NULL,
                finished_at TEXT,
                duration_ms INTEGER,
                result TEXT,
                error TEXT
            );

            CREATE INDEX IF NOT EXISTS idx_operations_started
                ON operations(started_ms DESC);

            CREATE TABLE IF NOT EXISTS dictionaries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                source TEXT NOT NULL,
                path TEXT NOT NULL UNIQUE,
                key_count INTEGER NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS recipes (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT NOT NULL,
                category TEXT NOT NULL,
                body TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS cards (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                uid TEXT NOT NULL,
                kind TEXT NOT NULL,
                notes TEXT NOT NULL,
                dump_path TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            UPDATE operations
            SET status = 'interrupted',
                finished_at = COALESCE(finished_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
                duration_ms = COALESCE(duration_ms, CAST(strftime('%s', 'now') AS INTEGER) * 1000 - started_ms),
                error = COALESCE(error, 'Приложение было закрыто до завершения операции')
            WHERE status = 'running';
            "#,
        )?;
        Ok(())
    }

    pub fn load_settings(&self) -> Result<Option<AppSettings>, StorageError> {
        let value: Option<String> = self
            .conn
            .query_row("SELECT value FROM settings WHERE key = 'app'", [], |row| {
                row.get(0)
            })
            .optional()?;
        match value {
            Some(value) => Ok(Some(serde_json::from_str(&value)?)),
            None => Ok(None),
        }
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), StorageError> {
        let value = serde_json::to_string(settings)?;
        self.conn.execute(
            "INSERT INTO settings(key, value) VALUES('app', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![value],
        )?;
        Ok(())
    }

    pub fn start_operation(&self, kind: &str, command: &str) -> Result<i64, StorageError> {
        let now = clock::now_rfc3339();
        let now_ms = clock::now_millis();
        self.conn.execute(
            "INSERT INTO operations(kind, command, status, started_at, started_ms)
             VALUES(?1, ?2, 'running', ?3, ?4)",
            params![kind, command, now, now_ms],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    pub fn finish_operation(
        &self,
        id: i64,
        status: &str,
        result: Option<&str>,
        error: Option<&str>,
    ) -> Result<(), StorageError> {
        let started_ms: Option<i64> = self
            .conn
            .query_row(
                "SELECT started_ms FROM operations WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        let duration = started_ms.map(|started| clock::now_millis() - started);
        self.conn.execute(
            "UPDATE operations
             SET status = ?2, finished_at = ?3, duration_ms = ?4, result = ?5, error = ?6
             WHERE id = ?1",
            params![id, status, clock::now_rfc3339(), duration, result, error],
        )?;
        Ok(())
    }

    pub fn list_operations(&self, limit: u32) -> Result<Vec<Operation>, StorageError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, kind, command, status, started_at, finished_at, duration_ms, result, error
             FROM operations
             ORDER BY started_ms DESC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit], |row| {
            Ok(Operation {
                id: row.get(0)?,
                kind: row.get(1)?,
                command: row.get(2)?,
                status: row.get(3)?,
                started_at: row.get(4)?,
                finished_at: row.get(5)?,
                duration_ms: row.get(6)?,
                result: row.get(7)?,
                error: row.get(8)?,
            })
        })?;
        let mut result = Vec::new();
        for row in rows {
            result.push(row?);
        }
        Ok(result)
    }

    pub fn clear_operations(&self) -> Result<(), StorageError> {
        self.conn.execute("DELETE FROM operations", [])?;
        Ok(())
    }

    pub fn list_dictionaries(&self) -> Result<Vec<DictionaryInfo>, StorageError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, name, source, path, key_count, created_at
             FROM dictionaries
             ORDER BY created_at DESC, id DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(DictionaryInfo {
                id: row.get(0)?,
                name: row.get(1)?,
                source: row.get(2)?,
                path: row.get(3)?,
                key_count: row.get(4)?,
                created_at: row.get(5)?,
            })
        })?;
        let mut result = Vec::new();
        for row in rows {
            result.push(row?);
        }
        Ok(result)
    }

    pub fn get_dictionary(&self, id: i64) -> Result<Option<DictionaryInfo>, StorageError> {
        let result = self
            .conn
            .query_row(
                "SELECT id, name, source, path, key_count, created_at
                 FROM dictionaries WHERE id = ?1",
                params![id],
                |row| {
                    Ok(DictionaryInfo {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        source: row.get(2)?,
                        path: row.get(3)?,
                        key_count: row.get(4)?,
                        created_at: row.get(5)?,
                    })
                },
            )
            .optional()?;
        Ok(result)
    }

    pub fn add_dictionary(
        &self,
        name: &str,
        source: &str,
        path: &str,
        key_count: i64,
    ) -> Result<DictionaryInfo, StorageError> {
        let now = clock::now_rfc3339();
        self.conn.execute(
            "INSERT INTO dictionaries(name, source, path, key_count, created_at)
             VALUES(?1, ?2, ?3, ?4, ?5)",
            params![name, source, path, key_count, now],
        )?;
        let id = self.conn.last_insert_rowid();
        Ok(DictionaryInfo {
            id,
            name: name.to_string(),
            source: source.to_string(),
            path: path.to_string(),
            key_count,
            created_at: now,
        })
    }

    pub fn list_recipes(&self) -> Result<Vec<Recipe>, StorageError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, name, description, category, body, updated_at
             FROM recipes
             ORDER BY updated_at DESC, id DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            let body: String = row.get(4)?;
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                body,
                row.get::<_, String>(5)?,
            ))
        })?;

        let mut result = Vec::new();
        for row in rows {
            let (id, name, description, category, body, updated_at) = row?;
            let body = serde_json::from_str(&body)?;
            result.push(Recipe {
                id,
                name,
                description,
                category,
                builtin: false,
                body,
                updated_at,
            });
        }
        Ok(result)
    }

    pub fn save_recipe(&self, recipe: &Recipe) -> Result<Recipe, StorageError> {
        let mut recipe = recipe.clone();
        recipe.builtin = false;
        if recipe.updated_at.trim().is_empty() {
            recipe.updated_at = clock::now_rfc3339();
        }
        let body = serde_json::to_string(&recipe.body)?;
        self.conn.execute(
            "INSERT INTO recipes(id, name, description, category, body, updated_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                description = excluded.description,
                category = excluded.category,
                body = excluded.body,
                updated_at = excluded.updated_at",
            params![
                recipe.id,
                recipe.name,
                recipe.description,
                recipe.category,
                body,
                recipe.updated_at
            ],
        )?;
        Ok(recipe)
    }

    pub fn delete_recipe(&self, id: &str) -> Result<(), StorageError> {
        self.conn
            .execute("DELETE FROM recipes WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn list_cards(&self) -> Result<Vec<Card>, StorageError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, name, uid, kind, notes, dump_path, created_at, updated_at
             FROM cards
             ORDER BY updated_at DESC, id DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(Card {
                id: row.get(0)?,
                name: row.get(1)?,
                uid: row.get(2)?,
                kind: row.get(3)?,
                notes: row.get(4)?,
                dump_path: row.get(5)?,
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
            })
        })?;
        let mut result = Vec::new();
        for row in rows {
            result.push(row?);
        }
        Ok(result)
    }

    pub fn save_card(&self, card: &Card) -> Result<Card, StorageError> {
        let now = clock::now_rfc3339();
        let mut card = card.clone();
        if card.created_at.trim().is_empty() {
            card.created_at = now.clone();
        }
        card.updated_at = now;
        if card.id == 0 {
            self.conn.execute(
                "INSERT INTO cards(name, uid, kind, notes, dump_path, created_at, updated_at)
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    card.name,
                    card.uid,
                    card.kind,
                    card.notes,
                    card.dump_path,
                    card.created_at,
                    card.updated_at
                ],
            )?;
            card.id = self.conn.last_insert_rowid();
        } else {
            self.conn.execute(
                "UPDATE cards
                 SET name = ?2, uid = ?3, kind = ?4, notes = ?5, dump_path = ?6, updated_at = ?7
                 WHERE id = ?1",
                params![
                    card.id,
                    card.name,
                    card.uid,
                    card.kind,
                    card.notes,
                    card.dump_path,
                    card.updated_at
                ],
            )?;
        }
        Ok(card)
    }

    pub fn delete_card(&self, id: i64) -> Result<(), StorageError> {
        self.conn
            .execute("DELETE FROM cards WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn clear_card_dump_path(&self, path: &str) -> Result<(), StorageError> {
        self.conn.execute(
            "UPDATE cards SET dump_path = NULL, updated_at = ?2
             WHERE dump_path = ?1 COLLATE NOCASE",
            params![path, clock::now_rfc3339()],
        )?;
        Ok(())
    }

    pub fn rewrite_legacy_paths(
        &self,
        old_prefix: &str,
        new_prefix: &str,
    ) -> Result<(), StorageError> {
        let pattern = format!("{old_prefix}%");
        self.conn.execute(
            "UPDATE dictionaries SET path = REPLACE(path, ?1, ?2) WHERE path LIKE ?3",
            params![old_prefix, new_prefix, pattern],
        )?;
        self.conn.execute(
            "UPDATE cards SET dump_path = REPLACE(dump_path, ?1, ?2) WHERE dump_path LIKE ?3",
            params![old_prefix, new_prefix, pattern],
        )?;
        Ok(())
    }

    pub fn delete_dictionary(&self, id: i64) -> Result<Option<String>, StorageError> {
        let path: Option<String> = self
            .conn
            .query_row(
                "SELECT path FROM dictionaries WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        if path.is_some() {
            self.conn
                .execute("DELETE FROM dictionaries WHERE id = ?1", params![id])?;
        }
        Ok(path)
    }
}

#[cfg(test)]
mod tests {
    use super::Storage;
    use crate::models::{AppSettings, Card};
    use crate::recipes::{Recipe, RecipeBody, RecipeStep};

    #[test]
    fn stores_settings_and_operations() {
        let storage = Storage::open_in_memory().unwrap();
        let settings = AppSettings {
            port: "COM8".into(),
            ..AppSettings::default()
        };
        storage.save_settings(&settings).unwrap();
        let loaded = storage.load_settings().unwrap().unwrap();
        assert_eq!(loaded.port, "COM8");

        let id = storage.start_operation("command", "hw version").unwrap();
        storage
            .finish_operation(id, "success", Some("ok"), None)
            .unwrap();
        let operations = storage.list_operations(10).unwrap();
        assert_eq!(operations.len(), 1);
        assert_eq!(operations[0].status, "success");
    }

    #[test]
    fn stores_dictionaries() {
        let storage = Storage::open_in_memory().unwrap();
        let info = storage
            .add_dictionary("test", "manual", "C:/tmp/test.dic", 3)
            .unwrap();
        assert_eq!(info.key_count, 3);
        assert_eq!(storage.list_dictionaries().unwrap().len(), 1);
        assert_eq!(
            storage.get_dictionary(info.id).unwrap().unwrap().name,
            "test"
        );
        let path = storage.delete_dictionary(info.id).unwrap();
        assert_eq!(path.as_deref(), Some("C:/tmp/test.dic"));
        assert!(storage.list_dictionaries().unwrap().is_empty());
    }

    #[test]
    fn stores_recipes() {
        let storage = Storage::open_in_memory().unwrap();
        let recipe = Recipe {
            id: "user:1".into(),
            name: "Test".into(),
            description: "demo".into(),
            category: "Tests".into(),
            builtin: false,
            body: RecipeBody {
                params: Vec::new(),
                steps: vec![RecipeStep::Command {
                    command: "hf search".into(),
                    timeout_secs: Some(90),
                    continue_on_error: false,
                    label: String::new(),
                }],
            },
            updated_at: String::new(),
        };
        let saved = storage.save_recipe(&recipe).unwrap();
        assert_eq!(saved.name, "Test");
        assert!(!saved.updated_at.is_empty());
        let list = storage.list_recipes().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].body.steps.len(), 1);

        let mut updated = saved.clone();
        updated.name = "Renamed".into();
        storage.save_recipe(&updated).unwrap();
        let list = storage.list_recipes().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "Renamed");

        storage.delete_recipe("user:1").unwrap();
        assert!(storage.list_recipes().unwrap().is_empty());
    }

    #[test]
    fn stores_cards() {
        let storage = Storage::open_in_memory().unwrap();
        let mut card = Card {
            id: 0,
            name: "Test card".into(),
            uid: "11 22 33 44".into(),
            kind: "MIFARE Classic 1K".into(),
            notes: String::new(),
            dump_path: Some("C:/tmp/card.bin".into()),
            created_at: String::new(),
            updated_at: String::new(),
        };
        let saved = storage.save_card(&card).unwrap();
        assert!(saved.id > 0);
        assert!(!saved.created_at.is_empty());
        assert_eq!(storage.list_cards().unwrap().len(), 1);

        card.id = saved.id;
        card.name = "Renamed card".into();
        storage.save_card(&card).unwrap();
        let list = storage.list_cards().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "Renamed card");

        storage.delete_card(saved.id).unwrap();
        assert!(storage.list_cards().unwrap().is_empty());
    }
}
