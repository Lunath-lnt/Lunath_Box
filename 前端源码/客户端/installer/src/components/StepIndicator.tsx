import { useTranslation } from "react-i18next";
import { LuCheck, LuShieldCheck } from "react-icons/lu";
import { cx } from "../lib/classNames";

interface StepIndicatorProps {
  currentStep: number;
}

const STEPS = [
  { n: 1, key: "step_mode" },
  { n: 2, key: "step_directory" },
  { n: 3, key: "step_install" },
  { n: 4, key: "step_finish" },
];

/** 左侧常驻步骤栏：编号 + 名称，已完成打勾，当前项高亮并带一条竖线连到下一项。 */
export default function StepIndicator({ currentStep }: StepIndicatorProps) {
  const { t } = useTranslation();
  const padded = String(Math.min(4, Math.max(1, currentStep))).padStart(2, "0");

  return (
    <aside className="rail">
      <div className="rail-head">
        <span className="rail-eyebrow">{t("wizard_label")}</span>
        <span className="rail-count">
          {padded}
          <span className="rail-count-total"> / 04</span>
        </span>
      </div>

      <ol className="steps">
        {STEPS.map((item) => {
          const isActive = currentStep === item.n;
          const isDone = currentStep > item.n;
          return (
            <li
              key={item.key}
              className={cx("step", isActive && "is-active", isDone && "is-done")}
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
