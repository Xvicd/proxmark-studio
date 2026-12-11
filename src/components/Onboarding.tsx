import { useId } from "react";
import { ArrowRight, Check, Circle, X } from "lucide-react";

import "./Onboarding.css";

export type OnboardingStep = {
  id: string;
  labelKey: string;
  hintKey?: string;
  done: boolean;
  actionLabelKey?: string;
  onAction?: () => void;
};

type Props = {
  steps: OnboardingStep[];
  t: (key: string) => string;
  onDismiss: () => void;
  titleKey?: string;
  subtitleKey?: string;
};

export default function Onboarding({
  steps,
  t,
  onDismiss,
  titleKey = "onboarding.title",
  subtitleKey = "onboarding.subtitle",
}: Props) {
  const titleId = useId();
  const total = steps.length;
  const done = steps.filter((step) => step.done).length;
  const percent = total === 0 ? 0 : Math.round((done / total) * 100);
  const complete = total > 0 && done === total;

  return (
    <section
      className={`onboarding-card${complete ? " complete" : ""}`}
      aria-labelledby={titleId}
    >
      <header className="onboarding-head">
        <div className="onboarding-heading">
          <h3 id={titleId}>{t(titleKey)}</h3>
          <p>{t(subtitleKey)}</p>
        </div>
        <div className="onboarding-head-aside">
          <span className="onboarding-count">
            {done}/{total}
          </span>
          <button
            type="button"
            className="onboarding-dismiss"
            onClick={onDismiss}
            title={t("common.close")}
            aria-label={t("common.close")}
          >
            <X size={15} />
          </button>
        </div>
      </header>

      <div
        className="onboarding-progress"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        aria-valuetext={`${done}/${total}`}
      >
        <span
          className="onboarding-progress-fill"
          style={{ width: `${percent}%` }}
        />
      </div>

      <ul className="onboarding-steps">
        {steps.map((step, index) => (
          <li
            key={step.id}
            className={`onboarding-step${step.done ? " done" : ""}`}
          >
            <span className="onboarding-step-index" aria-hidden="true">
              {step.done ? (
                <Check size={14} strokeWidth={3} />
              ) : (
                <>
                  <Circle
                    className="onboarding-step-circle"
                    size={26}
                    strokeWidth={1.5}
                  />
                  <span className="onboarding-step-number">{index + 1}</span>
                </>
              )}
            </span>

            <div className="onboarding-step-body">
              <strong className="onboarding-step-label">
                {t(step.labelKey)}
              </strong>
              {step.hintKey ? (
                <p className="onboarding-step-hint">{t(step.hintKey)}</p>
              ) : null}
            </div>

            {!step.done && step.onAction ? (
              <button
                type="button"
                className="onboarding-step-action"
                onClick={step.onAction}
              >
                <span>{t(step.actionLabelKey ?? "onboarding.action")}</span>
                <ArrowRight size={14} />
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
