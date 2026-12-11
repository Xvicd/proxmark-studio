import { AlertTriangle, CheckCircle2, Info } from "lucide-react";
import type { ToastKind } from "../types";

type Props = {
  kind: ToastKind;
  message: string;
};

export default function Toast({ kind, message }: Props) {
  const Icon =
    kind === "success"
      ? CheckCircle2
      : kind === "error"
        ? AlertTriangle
        : Info;
  return (
    <div className={`toast ${kind}`} role="status">
      <Icon size={18} />
      <span>{message}</span>
    </div>
  );
}
