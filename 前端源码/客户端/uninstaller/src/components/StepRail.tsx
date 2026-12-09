import { useTranslation } from "react-i18next";
import { LuCheck, LuShieldCheck } from "react-icons/lu";

interface StepRailProps {
  currentStep: number;
}

/** 卸载只有三步，步骤栏沿用安装器同一套 .rail / .steps / .step 样式，视觉完全一致 */
const STEPS = [
  { n: 1, key: "step_confirm" },
  { n: 2, key: "step_remove" },
  { n: 3, key: "step_done" },
];

export default function StepRail({ currentStep }: StepRailProps) {
  const { t } = useTranslation();
  const padded = String(Math.min(3, Math.max(1, currentStep))).padStart(2, "0");

  return (
    <aside className="rail">
      <div className="rail-head">
        <span className="rail-eyebrow">{t("wizard_label")}</span>
        <span className="rail-count">
          {padded}
          <span className="rail-count-total"> / 03</span>
        </span>
      </div>

      <ol className="steps">
        {STEPS.map((item) => {
          const isActive = currentStep === item.n;
          const isDone = currentStep > item.n;
          return (
            <li
              key={item.key}
              className={`step${isActive ? " is-active" : ""}${isDone ? " is-done" : ""}`}
              aria-current={isActive ? "step" : undefined}
            >
              <span className="step-dot">
                {isDone ? <LuCheck size={13} aria-hidden="true" /> : String(item.n).padStart(2, "0")}
              </span>
              <span className="step-label">{t(item.key)}</span>
            </li>
          );
        })}
      </ol>

      <div className="rail-foot">
        <span className="rail-note">
          <LuShieldCheck size={13} aria-hidden="true" />
          {t("rail_note")}
        </span>
        <span className="rail-license">{t("rail_license")}</span>
      </div>
    </aside>
  );
}
