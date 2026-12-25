// The Rewards page became the incentives program (owner 2026-12-25). Old links land on /incentives; its
// sections keep the old anchors (#why, #how, #trust).
import { redirect } from "next/navigation";

export default function RewardsPage() {
  redirect("/incentives");
}
