import type { AppSettings } from "./types";

export const defaultSettings: AppSettings = {
  client_path: "",
  port: "",
  baud: null,
  extra_args: "",
  use_mock: false,
  language: "ru",
  theme: "dark",
  command_timeout_secs: 300,
  incognito: true,
  wait_for_port: false,
  auto_refresh_catalog: true,
  expert_mode: false,
};
