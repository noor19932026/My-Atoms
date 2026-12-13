import type { RepairState } from "./repair";
import { Icon } from "../StudioIcons";
import styles from "./Acceptance.module.css";

export default function RepairStatus({ state, scope }: { state: RepairState; scope: string }) {
  return <div className={styles.repair} data-repair={state.verified ? "verified" : "pending"}>
    <div>
      <strong><Icon name={state.verified ? "check" : "plan"} size={15}/>{state.label}</strong>
      <small>{scope}</small>
    </div>
    <p>{state.detail}</p>
  </div>;
}
