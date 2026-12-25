import { useAgentProfiles, useAppearances } from './lib-catalog-resources.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import { queueCelebration } from './lib-celebrations.ts';
import { useEffect, useMemo, useState } from "react";
import {
  intents,
  mutate,
  newId,
  read,
  type Data,
  type Params,
} from "./lib-api.ts";
import { ago, clock } from "./lib-format.ts";
import { href, useResource } from "./lib-hooks.ts";
import { useOnChange } from "./lib-hooks2.ts";
import { useEventCallback, useStore, useSystemTick } from "./lib-store.ts";
import { Avatar } from "./ui-avatar.tsx";
import {
  Button,
  Dialog,
  ErrorNote,
  Field,
  Loading,
  Notice,
  Pill,
  useAction,
} from "./ui-kit.tsx";
import { responsibilityLabel } from "./lib-squads.ts";
import { useApp } from "./view-shell.tsx";
import "./styles-squad-feedback.css";
import { Select } from './ui-select.tsx';

export type SquadFeedback = Data<"squads.feedback.get">;
type Contribution = Data<"squads.runs.contributions">["items"][number];
type Rating = Params<"squads.feedback.record">["rating"];
type Reason = NonNullable<Params<"squads.feedback.record">["reason"]>;

export const feedbackReasons = (): Array<[Reason, string]> => [
  ["correctness", tr("结果正确性", "Correctness")],
  ["requirements", tr("需求覆盖", "Requirement coverage")],
  ["style", tr("风格与呈现", "Style and presentation")],
  ["verification", tr("验证是否充分", "Verification quality")],
  ["efficiency", tr("效率", "Efficiency")],
  ["collaboration", tr("协作", "Collaboration")],
  ["environment", tr("工具或环境", "Tools or environment")],
  ["other", tr("其他", "Other")],
];

function configurationDescription(value: unknown) {
  const config =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const actual =
    config.confirmed === true && typeof config.actual_model === "string"
      ? config.actual_model
      : null;
  return [
    actual
      ? tr("实际模型：", "Actual model: ") + actual
      : typeof config.requested_model === "string"
        ? tr("请求模型：", "Requested model: ") + config.requested_model
        : tr("请求模型：跟随 Agent", "Requested model: Agent default"),
    typeof config.model_provider === "string"
      ? tr("路由：", "Route: ") + config.model_provider
      : null,
    typeof config.reasoning_effort === "string"
      ? tr("思考强度：", "Reasoning effort: ") + config.reasoning_effort
      : null,
    actual ? tr("运行端已确认", "Confirmed by runtime") : tr("实际模型未确认", "Actual model unconfirmed"),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Collect every page before matching the unique task episode; older runs can own its slot. */
export async function loadSquadFeedback(
  squadId: string,
  projectId: string | undefined,
  signal: AbortSignal,
) {
  const result: SquadFeedback[] = [];
  let before: number | undefined;
  for (;;) {
    const page = await read(
      "squads.feedback.list",
      {
        squad_id: squadId,
        ...(projectId ? { project_id: projectId } : {}),
        include_withdrawn: true,
        limit: 200,
        ...(before ? { before } : {}),
      },
      signal,
    );
    result.push(...page.items);
    if (
      !page.next_cursor ||
      page.items.length < 200 ||
      page.next_cursor === before
    )
      break;
    before = page.next_cursor;
  }
  return result;
}

export function pendingSquadIntent(
  params: unknown,
  predicate: (value: Record<string, unknown>) => boolean,
) {
  return (
    !!params &&
    typeof params === "object" &&
    predicate(params as Record<string, unknown>)
  );
}

export function SquadRunFeedback({
  runId,
  squadId,
  refreshKey = 0,
}: {
  runId: string;
  squadId: string;
  refreshKey?: number;
}) {
  useLocale();
  const { systemTick: appSystemTick } = useApp();
  const systemTick = useSystemTick(appSystemTick);
  const run = useResource("feedback-run:" + runId, (signal) =>
    read("squads.runs.get", { run_id: runId }, signal),
  );
  const contributions = useResource("contributions:" + runId, (signal) =>
    read("squads.runs.contributions", { run_id: runId }, signal),
  );
  const records = useResource(
    run.data ? "feedback:" + squadId + ":" + run.data.project_id : null,
    (signal) => loadSquadFeedback(squadId, run.data?.project_id, signal),
  );
  const profiles = useAgentProfiles(true);
  const appearances = useAppearances();
  const [historyId, setHistoryId] = useState<string | null>(null);
  useEffect(() => setHistoryId(null), [runId]);
  const pending = useStore(intents);
  const pendingRunIds = [
    ...new Set(
      pending.flatMap((intent) => {
        if (intent.method !== "squads.feedback.record") return [];
        const p = intent.params as Params<"squads.feedback.record">;
        return p?.squad_id === squadId && p.run_id !== runId ? [p.run_id] : [];
      }),
    ),
  ].sort();
  const pendingEpisodes = useResource(
    pendingRunIds.length
      ? "feedback-pending-runs:" + JSON.stringify(pendingRunIds)
      : null,
    async (signal) =>
      Object.fromEntries(
        await Promise.all(
          pendingRunIds.map(async (id) => {
            const pendingRun = await read(
              "squads.runs.get",
              { run_id: id },
              signal,
            );
            return [id, pendingRun.project_id + "/" + pendingRun.task_id];
          }),
        ),
      ),
  );
  const reload = () => {
    run.reload();
    contributions.reload();
    records.reload();
  };
  const pendingKey = pending
    .filter((intent) => intent.method.startsWith("squads.feedback."))
    .map((intent) => intent.requestId)
    .join("/");
  useOnChange(reload, [systemTick, refreshKey, pendingKey]);
  const groups = useMemo(() => {
    const grouped = new Map<string, Contribution[]>();
    for (const item of contributions.data?.items ?? [])
      grouped.set(item.member_id, [
        ...(grouped.get(item.member_id) ?? []),
        item,
      ]);
    return [...grouped.entries()].map(([memberId, items]) => ({
      memberId,
      items: items.sort(
        (a, b) =>
          Number(b.kind === "coordination") - Number(a.kind === "coordination"),
      ),
    }));
  }, [contributions.data]);
  const loading = !contributions.data || !run.data || !records.data;
  const error = contributions.error ?? run.error ?? records.error;
  return (
    <section className="sf-feedback" aria-labelledby="sf-feedback-title">
      <div className="sf-section-head">
        <div>
          <span className="sf-eyebrow">{tr("这一轮的合作", "This collaboration")}</span>
          <h2 id="sf-feedback-title">{tr("给成员一点反馈", "Give members feedback")}</h2>
        </div>
        <span className="sf-caption">{tr("可跳过，稍后再评", "Optional — review later")}</span>
      </div>
      <ErrorNote
        error={error}
        onRetry={() => {
          run.reload();
          reload();
        }}
      />
      {loading ? (
        !error ? (
          <Loading label={tr("读取实际贡献", "Loading contributions")} />
        ) : null
      ) : !groups.length && !error ? (
        <div className="sf-empty">
          <span className="sf-empty-mark" aria-hidden="true">
            ○
          </span>
          <b>{tr("还没有可评价的贡献", "No contributions to review yet")}</b>
          <p>{tr("成员执行结束后，会按实际承担的工作出现在这里。", "Completed work will appear here under each member's responsibilities.")}</p>
        </div>
      ) : (
        groups.map((group) => {
          const member = run.data?.members.find(
            (item) => item.member_id === group.memberId,
          );
          const profile = profiles.data?.find(
            (item) => item.id === member?.agent_profile_id,
          );
          const appearance = appearances.data?.find(
            (item) => item.agent_profile_id === member?.agent_profile_id,
          );
          return (
            <article className="sf-member-feedback" key={group.memberId}>
              <header className="sf-member-head">
                <Avatar
                  seedId={member?.agent_profile_id ?? group.memberId}
                  label={profile?.name ?? group.memberId}
                  state="standby"
                  size={38}
                  appearance={appearance?.appearance}
                />
                <div>
                  <b>{profile?.name ?? group.memberId}</b>
                  <span>
                    {group.memberId === run.data?.current_supervisor_member_id
                      ? tr("主管 · ", "Lead · ")
                      : ""}
                    {group.items.length}{tr("项贡献", " contributions")}</span>
                </div>
              </header>
              <div className="sf-feedback-rows">
                {group.items.map((item) => {
                  const history =
                    records.data?.filter(
                      (record) =>
                        record.episode_id === contributions.data?.episode_id &&
                        record.member_id === item.member_id &&
                        record.kind === item.kind &&
                        record.domain === item.domain,
                    ) ?? [];
                  const previous = history.find(
                    (record) => record.status === "active",
                  );
                  return (
                    <ContributionFeedback
                      key={
                        runId +
                        "/" +
                        group.memberId +
                        "/" +
                        item.kind +
                        "/" +
                        item.domain
                      }
                      item={item}
                      profileId={member?.agent_profile_id}
                      previous={previous}
                      history={history}
                      snapshot={records.data!}
                      unavailable={
                        records.loading ||
                        !!records.error ||
                        contributions.loading ||
                        !!contributions.error
                      }
                      episodeId={contributions.data!.episode_id}
                      pendingEpisodes={pendingEpisodes.data}
                      squadId={squadId}
                      runId={runId}
                      projectId={run.data?.project_id ?? null}
                      onChanged={reload}
                      onHistory={setHistoryId}
                    />
                  );
                })}
              </div>
            </article>
          );
        })
      )}
      {historyId ? (
        <SquadFeedbackHistory
          id={historyId}
          onClose={() => setHistoryId(null)}
        />
      ) : null}
    </section>
  );
}

function ContributionFeedback({
  item,
  profileId,
  previous,
  history,
  snapshot,
  unavailable,
  episodeId,
  pendingEpisodes,
  squadId,
  runId,
  projectId,
  onChanged,
  onHistory,
}: {
  item: Contribution;
  profileId?: string;
  previous?: SquadFeedback;
  history: SquadFeedback[];
  snapshot: SquadFeedback[];
  unavailable: boolean;
  episodeId: string;
  pendingEpisodes?: Record<string, string>;
  squadId: string;
  runId: string;
  projectId: string | null;
  onChanged: () => void;
  onHistory: (id: string) => void;
}) {
  useLocale();
  const action = useAction();
  const pending = useStore(intents);
  const [details, setDetails] = useState(false);
  const [rating, setRating] = useState<Rating>(previous?.rating ?? "positive");
  const [reason, setReason] = useState<Reason | "">(previous?.reason ?? "");
  const [comment, setComment] = useState(previous?.comment ?? "");
  const [settling, setSettling] = useState(false);
  useEffect(() => setSettling(false), [snapshot]);
  const syncFeedbackDraft = useEventCallback(() => {
    setRating(previous?.rating ?? "positive");
    setReason(previous?.reason ?? "");
    setComment(previous?.comment ?? "");
  });
  useEffect(() => {
    syncFeedbackDraft();
  }, [previous?.id, previous?.revision, syncFeedbackDraft]);
  const relatedIntents = pending.filter(
    (intent) =>
      intent.method.startsWith("squads.feedback.") &&
      pendingSquadIntent(
        intent.params,
        (p) =>
          history.some((record) => record.id === p.id) ||
          (p.squad_id === squadId &&
            p.member_id === item.member_id &&
            p.kind === item.kind &&
            p.domain === item.domain &&
            (p.run_id === runId ||
              typeof p.run_id !== "string" ||
              !pendingEpisodes?.[p.run_id] ||
              pendingEpisodes[p.run_id] === episodeId)),
      ),
  );
  const uncertain = relatedIntents.length > 0;
  const unknown = relatedIntents.some((intent) => !!intent.error);
  const blocked = !!action.busy || uncertain || unavailable || settling;
  const save = (value: Rating, withNote = false) => {
    if (blocked) return;
    setRating(value);
    void action
      .run(
        "save",
        () =>
          previous
            ? mutate(
                "squads.feedback.revise",
                {
                  id: previous.id,
                  expected_revision: previous.revision,
                  rating: value,
                  reason: withNote ? reason || null : previous.reason,
                  comment: withNote ? comment.trim() : previous.comment,
                  idempotency_key: newId("feedback-edit"),
                },
                tr("修改职责反馈", "Edit responsibility feedback"),
              )
            : mutate(
                "squads.feedback.record",
                {
                  id: newId("feedback"),
                  squad_id: squadId,
                  run_id: runId,
                  member_id: item.member_id,
                  kind: item.kind,
                  domain: item.domain,
                  rating: value,
                  ...(withNote && reason ? { reason } : {}),
                  comment: withNote ? comment.trim() : "",
                  idempotency_key: newId("feedback"),
                },
                tr("记录职责反馈", "Record responsibility feedback"),
              ),
        tr("反馈已保存", "Feedback saved"),
      )
      .then((result) => {
        if (result) {
          setSettling(true);
          if (value === "positive" && previous?.rating !== "positive" && profileId) {
            queueCelebration([profileId]);
          }
          onChanged();
          if (withNote) setDetails(false);
        }
      });
  };
  const configurations = [
    ...new Map(
      item.configurations.map((value) => [JSON.stringify(value), value]),
    ).values(),
  ];
  return (
    <div className="sf-feedback-row" data-rating={previous?.rating ?? "none"}>
      <div className="sf-contribution-title">
        <b>{responsibilityLabel(item.kind, item.domain)}</b>
        <span className="sf-caption">
          {item.job_ids.length}{tr("次执行", " runs")}{configurations.length > 1 ? tr(" · 多种配置", " · Multiple configurations") : ""}
        </span>
      </div>
      <div
        className="sf-rating-actions"
        role="group"
        aria-label={responsibilityLabel(item.kind, item.domain) + tr("评价", "Review")}
      >
        <button
          type="button"
          className="sf-rate sf-rate-positive"
          aria-pressed={previous?.rating === "positive"}
          disabled={blocked}
          onClick={() => save("positive")}
        >
          <span aria-hidden="true">👍</span>{tr("这次做得好", "Good fit this time")}</button>
        <button
          type="button"
          className="sf-rate sf-rate-improve"
          aria-pressed={previous?.rating === "needs_improvement"}
          disabled={blocked}
          onClick={() => save("needs_improvement")}
        >
          <span aria-hidden="true">↗</span>{tr("这次不太合适", "Not a good fit this time")}</button>
        <Button
          small
          variant="quiet"
          disabled={blocked}
          onClick={() => setDetails(!details)}
        >
          {details
            ? tr("收起", "Collapse")
            : previous?.comment || previous?.reason
              ? tr("查看与补充", "View and add notes")
              : tr("补充说明", "Additional notes")}
        </Button>
      </div>
      <ErrorNote
        error={action.error?.uncertain && !unknown ? null : action.error}
        onRetry={() => {
          action.clear();
          onChanged();
        }}
      />
      {unknown ? (
        <Notice tone="unknown" title={tr("这次反馈还未确认", "This feedback is unconfirmed")}>{tr("先在「未确认的操作」中按原编号核对。", "Check the original request in Unconfirmed operations first.")}</Notice>
      ) : null}
      {previous && !details ? (
        <div className="sf-record-foot">
          <span>
            {ago(previous.updated_at)}
            {previous.run_id !== runId ? tr(" · 同一任务已评", " · Already reviewed for this task") : ""}
            {previous.mixed_configuration ? tr(" · 多种运行配置", " · Multiple runtime configurations") : ""}
          </span>
          <button type="button" onClick={() => onHistory(previous.id)}>{tr("记录", "Records")}</button>
        </div>
      ) : null}
      {history.some((record) => record.status === "withdrawn") ? (
        <div className="sf-record-foot">
          <span>{previous ? tr("此前撤回的评价", "Previously withdrawn feedback") : tr("评价已撤回，可重新记录", "Feedback withdrawn. You can record it again.")}</span>
          {history
            .filter((record) => record.status === "withdrawn")
            .map((record, index) => (
              <button
                type="button"
                key={record.id}
                onClick={() => onHistory(record.id)}
              >{tr("撤回记录", "Withdrawal history")}{index ? " " + (index + 1) : ""}
              </button>
            ))}
        </div>
      ) : null}
      {details ? (
        <div className="sf-note-editor">
          <div className="sf-note-fields">
            <Field label={tr("本次反馈", "This feedback")}>
              <Select
                value={rating}
                onChange={(event) => setRating(event.target.value as Rating)}
                disabled={blocked}
              >
                <option value="positive">{tr("这次做得好", "Good fit this time")}</option>
                <option value="needs_improvement">{tr("这次不太合适", "Not a good fit this time")}</option>
              </Select>
            </Field>
            <Field label={tr("原因（选填）", "Reason (optional)")}>
              <Select
                value={reason}
                onChange={(event) =>
                  setReason(event.target.value as Reason | "")
                }
                disabled={blocked}
              >
                <option value="">{tr("不选择", "None")}</option>
                {feedbackReasons().map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {reason === "environment" ? (
            <span className="sf-caption">{tr("环境原因会单独保留，不计入表现负评。", "Environment issues are recorded separately and do not count as negative performance feedback.")}</span>
          ) : null}
          <Field label={tr("补充说明（选填）", "Notes (optional)")}>
            <textarea
              rows={3}
              maxLength={2000}
              value={comment}
              disabled={blocked}
              onChange={(event) => setComment(event.target.value)}
              placeholder={tr("留下这次合作中值得记住的地方", "What should we remember about this collaboration?")}
            />
          </Field>
          <div className="sf-evidence-links">
            {item.session_ids.map((id, index) => (
              <a
                key={id}
                href={href({ project: projectId, view: "executions", item: id })}
              >{tr("查看执行", "View execution")}{index + 1} ↗
              </a>
            ))}
          </div>
          {configurations.length ? (
            <div className="sf-configuration-list">
              {configurations.map((config, index) => (
                <span className="sf-caption" key={index}>
                  {configurationDescription(config)}
                </span>
              ))}
            </div>
          ) : (
            <span className="sf-caption">{tr("模型配置未确认", "Model configuration unconfirmed")}</span>
          )}
          <div className="sf-editor-actions">
            {previous ? (
              <>
                <Button
                  small
                  variant="quiet"
                  disabled={blocked}
                  onClick={() => onHistory(previous.id)}
                >{tr("历史记录", "History")}</Button>
                <Button
                  small
                  variant="quiet"
                  disabled={blocked}
                  onClick={() => {
                    void action
                      .run(
                        "withdraw",
                        () =>
                          mutate(
                            "squads.feedback.withdraw",
                            {
                              id: previous.id,
                              expected_revision: previous.revision,
                              idempotency_key: newId("withdraw"),
                            },
                            tr("撤回职责反馈", "Withdraw responsibility feedback"),
                          ),
                        tr("已撤回反馈", "Feedback withdrawn"),
                      )
                      .then((result) => {
                        if (result) {
                          setSettling(true);
                          onChanged();
                          setDetails(false);
                        }
                      });
                  }}
                >{tr("撤回评价", "Withdraw feedback")}</Button>
              </>
            ) : null}
            <Button
              small
              variant="primary"
              busy={action.busy === "save"}
              disabled={blocked}
              onClick={() => save(rating, true)}
            >{tr("保存说明", "Save notes")}</Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function SquadFeedbackHistory({
  id,
  onClose,
}: {
  id: string;
  onClose: () => void;
}) {
  useLocale();
  const record = useResource("feedback-detail:" + id, (signal) =>
    read("squads.feedback.get", { id }, signal),
  );
  const history = useResource("feedback-history:" + id, (signal) =>
    read("squads.feedback.history", { id, limit: 100 }, signal),
  );
  const run = useResource(
    record.data ? "feedback-history-run:" + record.data.run_id : null,
    (signal) =>
      read("squads.runs.get", { run_id: record.data!.run_id }, signal),
  );
  const profiles = useAgentProfiles(true);
  const profileId = run.data?.members.find(
    (member) => member.member_id === record.data?.member_id,
  )?.agent_profile_id;
  const memberName =
    profiles.data?.find((profile) => profile.id === profileId)?.name ??
    record.data?.member_id;
  const { go } = useApp();
  return (
    <Dialog
      open
      layout="fixed"
      height="md"
      title={tr("这项反馈的记录", "Feedback history")}
      onClose={onClose}
      footer={<Button onClick={onClose}>{tr("完成", "Done")}</Button>}
    >
      <ErrorNote
        error={record.error ?? history.error}
        onRetry={() => {
          record.reload();
          history.reload();
        }}
      />
      {!record.data && !record.error ? (
        <Loading label={tr("读取反馈", "Loading feedback")} />
      ) : record.data ? (
        <div className="sf-feedback-detail">
          <div className="sf-detail-summary">
            <Pill
              tone={
                record.data.status === "withdrawn"
                  ? "muted"
                  : record.data.rating === "positive"
                    ? "ended"
                    : "wait"
              }
            >
              {record.data.status === "withdrawn"
                ? tr("已撤回", "Withdrawn")
                : record.data.rating === "positive"
                  ? tr("这次做得好", "Good fit this time")
                  : tr("这次不太合适", "Not a good fit this time")}
            </Pill>
            <b>{responsibilityLabel(record.data.kind, record.data.domain)}</b>
          </div>
          <span className="sf-caption">
            {memberName}{tr("· 用户评价 ·", "· User feedback ·")}{clock(record.data.updated_at)}
          </span>
          {record.data.comment ? (
            <p className="sf-feedback-comment">{record.data.comment}</p>
          ) : null}
          <dl className="kv">
            <dt>{tr("原因", "Reason")}</dt>
            <dd>
              {feedbackReasons().find(
                ([key]) => key === record.data?.reason,
              )?.[1] ?? tr("未补充", "No notes")}
            </dd>
            <dt>{tr("配置", "Configuration")}</dt>
            <dd>
              {record.data.mixed_configuration
                ? tr("本次经历使用了多种配置", "This experience used multiple configurations")
                : null}
              <div className="sf-configuration-list">
                {(record.data.configuration_variants.length
                  ? record.data.configuration_variants
                  : [record.data.configuration]
                ).map((config, index) => (
                  <span className="sf-caption" key={index}>
                    {configurationDescription(config)}
                  </span>
                ))}
              </div>
            </dd>
            <dt>{tr("实际执行", "Actual execution")}</dt>
            <dd>
              {record.data.evidence.session_ids.map((sessionId, index) => (
                <button
                  className="sf-text-link"
                  type="button"
                  key={sessionId}
                  onClick={() => {
                    go({
                      project: record.data!.project_id,
                      view: "executions",
                      item: sessionId,
                    });
                    onClose();
                  }}
                >{tr("执行", "Execution")}{index + 1} ↗
                </button>
              ))}
            </dd>
          </dl>
          <div className="sf-history-list">
            <h3>
              {record.data.revision > 100 ? tr("最近 100 次修改", "Latest 100 revisions") : tr("修改历史", "Revision history")}
            </h3>
            {!history.data && !history.error ? (
              <Loading label={tr("读取修改历史", "Loading revision history")} />
            ) : null}
            {history.data?.map((entry) => (
              <div className="sf-history-entry" key={entry.revision}>
                <span>r{entry.revision}</span>
                <div>
                  <b>
                    {entry.status === "withdrawn"
                      ? tr("已撤回", "Withdrawn")
                      : entry.rating === "positive"
                        ? tr("这次做得好", "Good fit this time")
                        : tr("这次不太合适", "Not a good fit this time")}
                  </b>
                  {entry.reason ? (
                    <p className="sf-caption">
                      {feedbackReasons().find(
                        ([key]) => key === entry.reason,
                      )?.[1] ?? entry.reason}
                    </p>
                  ) : null}
                  {entry.comment ? <p>{entry.comment}</p> : null}
                  <time>{clock(entry.updated_at)}</time>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
