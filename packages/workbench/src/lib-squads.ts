import { t as tr, useLocale } from './lib-i18n.ts';
import type { Data } from "./lib-api.ts";
import type { Tone } from "./lib-labels.ts";

export type Squad = Data<"squads.get">;
export type SquadRun = Data<"squads.runs.get">;
export const responsibilityKinds: Record<string, string> = {
  get analysis() { return tr("需求分析", "Requirements"); },
  get design() { return tr("方案设计", "Solution design"); },
  get implementation() { return tr("实现", "Implementation"); },
  get review() { return tr("审阅", "Review"); },
  get verification() { return tr("测试验证", "Verification"); },
  get delivery() { return tr("工程交付", "Delivery"); },
  get coordination() { return tr("协作统筹", "Coordination"); },
};
export const domainLabels: Record<string, string> = {
  get general() { return tr("通用", "General"); },
  get "front-end"() { return tr("前端", "Frontend"); },
  get frontend() { return tr("前端", "Frontend"); },
  get "back-end"() { return tr("后端", "Backend"); },
  get backend() { return tr("后端", "Backend"); },
  get data() { return tr("数据", "Data"); },
  get runtime() { return tr("运行环境", "Runtime"); },
  get documentation() { return tr("文档", "Documentation"); },
};
export function responsibilityLabel(kind: string, domain: string) {
  const role = responsibilityKinds[kind] ?? kind;
  return domain === "general"
    ? role
    : (domainLabels[domain] ?? domain) + " · " + role;
}
const states: Record<string, [string, Tone]> = {
  get draft(): [string, Tone] { return [tr("待开始", "Not started"), "muted"]; },
  get running(): [string, Tone] { return [tr("进行中", "In progress"), "active"]; },
  get paused(): [string, Tone] { return [tr("已暂停", "Paused"), "wait"]; },
  get needs_attention(): [string, Tone] { return [tr("需要处理", "Needs attention"), "unknown"]; },
  get review_required(): [string, Tone] { return [tr("待你验收", "Awaiting your review"), "plum"]; },
  get accepted(): [string, Tone] { return [tr("已验收", "Accepted"), "accepted"]; },
  get changes_requested(): [string, Tone] { return [tr("待修改", "Changes requested"), "wait"]; },
  get cancelled(): [string, Tone] { return [tr("已取消", "Cancelled"), "muted"]; },
};
export const runLabel = (state: string) => states[state]?.[0] ?? state;
export const runTone = (state: string): Tone => states[state]?.[1] ?? "unknown";
export const runHeadline = (goal: string) =>
  goal.split("\n").map((line) => line.trim()).find(Boolean) ?? "";
