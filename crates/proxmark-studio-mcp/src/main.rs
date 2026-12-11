use std::io::{self, BufRead, Write};

use serde_json::{json, Value};

use proxmark_studio_ops::Ops;

fn main() {
    let ops = match Ops::open() {
        Ok(ops) => ops,
        Err(error) => {
            eprintln!("proxmark-studio-mcp: {error}");
            std::process::exit(1);
        }
    };

    let stdin = io::stdin();
    let mut stdout = io::stdout();
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(line) => line,
            Err(error) => {
                eprintln!("proxmark-studio-mcp: stdin error: {error}");
                break;
            }
        };
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let request: Value = match serde_json::from_str(line) {
            Ok(value) => value,
            Err(error) => {
                write_json(
                    &mut stdout,
                    &json!({
                        "jsonrpc": "2.0",
                        "id": Value::Null,
                        "error": { "code": -32700, "message": format!("Parse error: {error}") }
                    }),
                );
                continue;
            }
        };

        let id = request.get("id").cloned().unwrap_or(Value::Null);
        let method = request.get("method").and_then(Value::as_str).unwrap_or("");
        if id.is_null() {
            // MCP notifications (for example notifications/initialized) have no response.
            continue;
        }

        let response = match method {
            "initialize" => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": { "tools": {} },
                    "serverInfo": {
                        "name": "proxmark-studio-mcp",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }
            }),
            "ping" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
            "tools/list" => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "tools": tool_definitions() }
            }),
            "tools/call" => handle_tools_call(&ops, id, &request),
            "resources/list" => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "resources": [] }
            }),
            "prompts/list" => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "prompts": [] }
            }),
            _ => json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": format!("Method not found: {method}") }
            }),
        };
        write_json(&mut stdout, &response);
    }

    ops.shutdown();
}

fn write_json(stdout: &mut io::Stdout, value: &Value) {
    if writeln!(stdout, "{value}").is_err() {
        return;
    }
    let _ = stdout.flush();
}

fn handle_tools_call(ops: &Ops, id: Value, request: &Value) -> Value {
    let params = request.get("params").cloned().unwrap_or_else(|| json!({}));
    let name = params.get("name").and_then(Value::as_str).unwrap_or("");
    let arguments = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    match call_tool(ops, name, &arguments) {
        Ok(value) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "content": [{
                    "type": "text",
                    "text": serde_json::to_string_pretty(&value).unwrap_or_else(|_| "null".into())
                }],
                "isError": false
            }
        }),
        Err(error) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "content": [{ "type": "text", "text": error }],
                "isError": true
            }
        }),
    }
}

fn call_tool(ops: &Ops, name: &str, args: &Value) -> Result<Value, String> {
    match name {
        "device_status" => Ok(to_value(ops.device_status())?),
        "ports_list" => Ok(to_value(ops.list_ports())?),
        "settings_get" => Ok(to_value(ops.settings())?),
        "pm3_run" => {
            let command = arg_str(args, "command")?;
            let timeout = arg_u64(args, "timeout_secs");
            let confirm = arg_bool(args, "confirm").unwrap_or(false);
            Ok(to_value(ops.run_command(&command, timeout, confirm)?)?)
        }
        "hf_search" => run_search(ops, "hf search", args),
        "lf_search" => run_search(ops, "lf search", args),
        "safe_write_mifare" => {
            let path = arg_str(args, "path")?;
            let key_path = args.get("key_path").and_then(Value::as_str);
            let force = arg_bool(args, "force").unwrap_or(false);
            let confirm = arg_bool(args, "confirm").unwrap_or(false);
            to_value(ops.safe_write_mifare(&path, key_path, force, confirm)?)
        }
        "safe_write_ndef_file" => {
            let path = arg_str(args, "path")?;
            let confirm = arg_bool(args, "confirm").unwrap_or(false);
            to_value(ops.safe_write_ndef_file(&path, confirm)?)
        }
        "safe_write_ndef_record" => {
            let payload: proxmark_studio_ops::NdefPayload =
                serde_json::from_value(args.clone()).map_err(|error| error.to_string())?;
            let confirm = arg_bool(args, "confirm").unwrap_or(false);
            to_value(ops.safe_write_ndef_record(&payload, confirm)?)
        }
        "key_recover" => {
            let request: proxmark_studio_ops::KeyRecoveryRequest =
                serde_json::from_value(args.clone()).map_err(|error| error.to_string())?;
            let timeout = arg_u64(args, "timeout_secs");
            let confirm = arg_bool(args, "confirm").unwrap_or(false);
            to_value(ops.key_recover(&request, timeout, confirm)?)
        }
        "dump_list" => Ok(to_value(ops.list_dumps())?),
        "dump_read" => {
            let path = arg_str(args, "path")?;
            Ok(to_value(ops.dump_details(&path)?)?)
        }
        "dump_compare" => {
            let left = arg_str(args, "left")?;
            let right = arg_str(args, "right")?;
            let block_size = arg_u64(args, "block_size").unwrap_or(16);
            let max_blocks = arg_u64(args, "max_blocks").unwrap_or(200) as usize;
            Ok(to_value(
                ops.compare_dumps(&left, &right, block_size, max_blocks)?,
            )?)
        }
        "dump_export_cu" => {
            let path = arg_str(args, "path")?;
            let output = args.get("output").and_then(Value::as_str);
            let output = ops.export_cu(&path, output)?;
            Ok(json!({ "path": output }))
        }
        "dump_extract_keys" => {
            let path = arg_str(args, "path")?;
            Ok(json!({
                "keys": proxmark_studio_core::dump::extract_keys(&path)?
            }))
        }
        "dump_guess" => {
            let path = arg_str(args, "path")?;
            Ok(to_value(proxmark_studio_core::dump::guess_card(&path)?)?)
        }
        "acl_audit" => {
            let path = arg_str(args, "path")?;
            Ok(to_value(ops.acl_audit(&path)?)?)
        }
        "dictionary_list" => Ok(to_value(ops.list_dictionaries()?)?),
        "dictionary_read" => {
            let id = arg_i64(args, "id")?;
            let limit = arg_u64(args, "limit").unwrap_or(5000) as u32;
            Ok(to_value(ops.read_dictionary(id, limit)?)?)
        }
        "dictionary_add" => {
            let name = arg_str(args, "name")?;
            if let Some(text) = args.get("text").and_then(Value::as_str) {
                Ok(to_value(ops.add_dictionary_text(&name, text, "mcp")?)?)
            } else {
                let keys = arg_str_array(args, "keys")?;
                Ok(to_value(ops.add_dictionary(&name, &keys, "mcp")?)?)
            }
        }
        _ => Err(format!("Unknown tool: {name}")),
    }
}

fn to_value<T: serde::Serialize>(value: T) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|error| error.to_string())
}

fn run_search(ops: &Ops, command: &str, args: &Value) -> Result<Value, String> {
    let timeout = arg_u64(args, "timeout_secs");
    Ok(to_value(ops.run_command(command, timeout, false)?)?)
}

fn arg_str(args: &Value, key: &str) -> Result<String, String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| format!("Missing string argument: {key}"))
}

fn arg_u64(args: &Value, key: &str) -> Option<u64> {
    args.get(key).and_then(Value::as_u64)
}

fn arg_i64(args: &Value, key: &str) -> Result<i64, String> {
    args.get(key)
        .and_then(Value::as_i64)
        .ok_or_else(|| format!("Missing integer argument: {key}"))
}

fn arg_bool(args: &Value, key: &str) -> Option<bool> {
    args.get(key).and_then(Value::as_bool)
}

fn arg_str_array(args: &Value, key: &str) -> Result<Vec<String>, String> {
    let values = args
        .get(key)
        .and_then(Value::as_array)
        .ok_or_else(|| format!("Missing array argument: {key}"))?;
    let mut result = Vec::new();
    for value in values {
        let text = value
            .as_str()
            .ok_or_else(|| format!("Array {key} must contain strings"))?;
        result.push(text.to_string());
    }
    Ok(result)
}

fn tool_definitions() -> Vec<Value> {
    vec![
        tool(
            "device_status",
            "Show Proxmark Studio settings, COM ports and current session state.",
            empty_schema(),
        ),
        tool(
            "ports_list",
            "List serial ports visible to the system.",
            empty_schema(),
        ),
        tool(
            "settings_get",
            "Read the saved Proxmark Studio settings (client path, port, timeouts).",
            empty_schema(),
        ),
        tool(
            "pm3_run",
            "Run one Iceman client command. Read-only commands run directly; writes and unknown commands require confirm=true. Shell escapes are rejected.",
            schema(
                json!({
                    "command": { "type": "string", "description": "Iceman command, for example hf search or hf mf chk --1k" },
                    "timeout_secs": { "type": "integer", "minimum": 1, "maximum": 3600 },
                    "confirm": { "type": "boolean", "description": "Required for writes and unknown commands" }
                }),
                &["command"],
            ),
        ),
        tool(
            "safe_write_mifare",
            "Safe Write a MIFARE Classic dump: backup, size/UID check, restore, verify, rollback on failure. Requires confirm=true.",
            schema(
                json!({
                    "path": { "type": "string", "description": "MIFARE dump path" },
                    "key_path": { "type": "string", "description": "Optional key file; a default FFFFFFFFFFFF key file is generated when omitted" },
                    "force": { "type": "boolean", "description": "Pass --force to hf mf restore" },
                    "confirm": { "type": "boolean", "description": "Must be true to write the card" }
                }),
                &["path", "confirm"],
            ),
        ),
        tool(
            "safe_write_ndef_file",
            "Safe Write an NDEF payload file to an NTAG/Ultralight tag: backup, UID check, write, verify, rollback on failure. Requires confirm=true.",
            schema(
                json!({
                    "path": { "type": "string", "description": "NDEF payload file" },
                    "confirm": { "type": "boolean", "description": "Must be true to write the tag" }
                }),
                &["path", "confirm"],
            ),
        ),
        tool(
            "safe_write_ndef_record",
            "Build a Text/URL/vCard/WiFi NDEF record and Safe Write it to an NTAG/Ultralight tag. Requires confirm=true.",
            schema(
                json!({
                    "kind": { "type": "string", "enum": ["text", "url", "vcard", "wifi"] },
                    "text": { "type": "string" },
                    "lang": { "type": "string" },
                    "url": { "type": "string" },
                    "name": { "type": "string" },
                    "phone": { "type": "string" },
                    "email": { "type": "string" },
                    "org": { "type": "string" },
                    "ssid": { "type": "string" },
                    "password": { "type": "string" },
                    "auth": { "type": "string" },
                    "confirm": { "type": "boolean", "description": "Must be true to write the tag" }
                }),
                &["kind", "confirm"],
            ),
        ),
        tool(
            "key_recover",
            "Run a MIFARE Classic key recovery mode: dictionary, autopwn, darkside, nested, hardnested or staticnested. Requires confirm=true.",
            schema(
                json!({
                    "mode": { "type": "string", "enum": ["dictionary", "autopwn", "darkside", "nested", "hardnested", "staticnested"] },
                    "size": { "type": "string", "enum": ["1k", "2k", "4k", "mini"] },
                    "dictionary": { "type": "string", "description": "Dictionary path for mode=dictionary" },
                    "block": { "type": "string", "description": "Input block for nested/hardnested/staticnested" },
                    "key_type": { "type": "string", "enum": ["A", "B"] },
                    "known_key": { "type": "string", "description": "Known 12-hex key for nested/hardnested/staticnested" },
                    "target_block": { "type": "string", "description": "Target block for nested/hardnested" },
                    "target_key_type": { "type": "string", "enum": ["A", "B"] },
                    "slow": { "type": "boolean", "description": "Pass --slow to hardnested" },
                    "dump_keys": { "type": "boolean", "description": "Add --dump/--dumpkeys" },
                    "extra": { "type": "string", "description": "Extra raw arguments" },
                    "timeout_secs": { "type": "integer", "minimum": 1, "maximum": 3600 },
                    "confirm": { "type": "boolean", "description": "Must be true to run the recovery" }
                }),
                &["mode", "confirm"],
            ),
        ),
        tool(
            "hf_search",
            "Search for 13.56 MHz tags (hf search).",
            schema(json!({ "timeout_secs": { "type": "integer", "minimum": 1, "maximum": 3600 } }), &[]),
        ),
        tool(
            "lf_search",
            "Search for 125 kHz tags (lf search).",
            schema(json!({ "timeout_secs": { "type": "integer", "minimum": 1, "maximum": 3600 } }), &[]),
        ),
        tool(
            "dump_list",
            "List dump files from the Proxmark Studio data directory and the Iceman client directories.",
            empty_schema(),
        ),
        tool(
            "dump_read",
            "Read a dump file, its MIFARE card information and ACL audit.",
            schema(json!({ "path": { "type": "string" } }), &["path"]),
        ),
        tool(
            "dump_compare",
            "Compare two dump files byte by byte.",
            schema(
                json!({
                    "left": { "type": "string" },
                    "right": { "type": "string" },
                    "block_size": { "type": "integer", "minimum": 1, "maximum": 256 },
                    "max_blocks": { "type": "integer", "minimum": 1, "maximum": 2000 }
                }),
                &["left", "right"],
            ),
        ),
        tool(
            "dump_export_cu",
            "Export a MIFARE Classic dump to Chameleon Ultra GUI JSON.",
            schema(
                json!({
                    "path": { "type": "string" },
                    "output": { "type": "string", "description": "Optional output path" }
                }),
                &["path"],
            ),
        ),
        tool(
            "dump_extract_keys",
            "Extract MIFARE Classic keys from sector trailers in a dump.",
            schema(json!({ "path": { "type": "string" } }), &["path"]),
        ),
        tool(
            "dump_guess",
            "Guess card UID, SAK, ATQA and type from a dump.",
            schema(json!({ "path": { "type": "string" } }), &["path"]),
        ),
        tool(
            "acl_audit",
            "Audit MIFARE Classic access conditions, default keys, readable Key B and read-only sectors.",
            schema(json!({ "path": { "type": "string" } }), &["path"]),
        ),
        tool(
            "dictionary_list",
            "List saved dictionaries.",
            empty_schema(),
        ),
        tool(
            "dictionary_read",
            "Read keys from a saved dictionary.",
            schema(
                json!({
                    "id": { "type": "integer" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 20000 }
                }),
                &["id"],
            ),
        ),
        tool(
            "dictionary_add",
            "Create a dictionary from a key array or a text blob.",
            schema(
                json!({
                    "name": { "type": "string" },
                    "keys": { "type": "array", "items": { "type": "string" } },
                    "text": { "type": "string", "description": "Alternative to keys: one or more 12-hex keys" }
                }),
                &["name"],
            ),
        ),
    ]
}

fn tool(name: &str, description: &str, input_schema: Value) -> Value {
    json!({
        "name": name,
        "description": description,
        "inputSchema": input_schema
    })
}

fn empty_schema() -> Value {
    json!({
        "type": "object",
        "properties": {},
        "additionalProperties": false
    })
}

fn schema(properties: Value, required: &[&str]) -> Value {
    json!({
        "type": "object",
        "properties": properties,
        "required": required,
        "additionalProperties": false
    })
}
