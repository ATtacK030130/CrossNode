import { useAgentProfiles, useAppearances } from './lib-catalog-resources.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import { useMemo, useRef, useState } from "react";
import {
  mutate,
  newId,
  read,
  toApiError,
  type ApiError,
  type Data,
} from "./lib-api.ts";
import { useResource } from "./lib-hooks.ts";
import { providerLabel } from "./lib-labels.ts";
import type { Profile } from "./lib-types.ts";
import { Avatar } from "./ui-avatar.tsx";
import { Icon } from "./ui-icons.tsx";
import {
  Button,
  Dialog,
  ErrorNote,
  Field,
  Loading,
  Notice,
} from "./ui-kit.tsx";
import { ModelOptions } from "./ui-model-options.tsx";
import "./styles-squads-library.css";

type Squad = Data<"squads.get">;
type Member = Squad["definition"]["members"][number];

function memberId(profileId: string) {
  // Stable between edits. Existing identities are restored from saved revisions below.
  let code = 2166136261;
  for (const character of profileId)
    code = Math.imul(code ^ character.charCodeAt(0), 16777619);
  return "m-" + profileId.slice(0, 72) + "-" + (code >>> 0).toString(36);
}

export function SquadEditor({
  squad,
  onClose,
  onSaved,
}: {
  squad?: Squad;
  onClose: () => void;
  onSaved: (value: Squad) => void;
}) {
  useLocale();
  const profiles = useAgentProfiles(true);
  const history = useResource(
    squad ? "squad-identities:" + squad.definition.id : null,
    (signal) =>
      read(
        "squads.history",
        { squad_id: squad!.definition.id, limit: 100 },
        signal,
      ),
  );
  const appearances = useAppearances();
  const [id] = useState(() => squad?.definition.id ?? newId("squad"));
  const [name, setName] = useState(squad?.definition.name ?? "");
  const [members, setMembers] = useState<Member[]>(
    squad?.definition.members ?? [],
  );
  const [supervisor, setSupervisor] = useState(
    squad?.definition.supervisor_member_id ?? "",
  );
  const [revision, setRevision] = useState(squad?.revision ?? 0);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [versionNote, setVersionNote] = useState("");
  const [archived, setArchived] = useState(squad?.archived ?? false);
  const submitted = useRef(false);
  const known = useMemo(() => {
    const map = new Map<string, string>();
    for (const record of [...(history.data ?? [])].reverse())
      for (const member of record.definition.members)
        map.set(member.agent_profile_id, member.id);
    for (const member of squad?.definition.members ?? [])
      map.set(member.agent_profile_id, member.id);
    return map;
  }, [history.data, squad]);
  const profileMap = new Map(
    (profiles.data ?? []).map((profile) => [profile.id, profile]),
  );
  const selected = new Set(members.map((member) => member.agent_profile_id));
  const unavailable = members.filter(
    (member) =>
      !profileMap.get(member.agent_profile_id) ||
      profileMap.get(member.agent_profile_id)?.archived_at,
  );
  const valid = Boolean(
    !archived &&
    name.trim() &&
    members.length &&
    supervisor &&
    members.some((member) => member.id === supervisor) &&
    !unavailable.length &&
    members.length <= 32 &&
    (!squad || history.data),
  );
  const blocked = busy || archived;

  const toggle = (profile: Profile) => {
    if (blocked) return;
    const old = members.find(
      (member) => member.agent_profile_id === profile.id,
    );
    if (old) {
      setMembers(members.filter((member) => member.id !== old.id));
      if (supervisor === old.id) setSupervisor("");
      if (expanded === old.id) setExpanded(null);
    } else if (!profile.archived_at && members.length < 32) {
      setMembers([
        ...members,
        {
          id: known.get(profile.id) ?? memberId(profile.id),
          agent_profile_id: profile.id,
        },
      ]);
    }
    setVersionNote("");
  };
  const updateOptions = (
    member: Member,
    model: string,
    effort: string,
    provider?: string,
  ) => {
    const runtime_options =
      model || effort || provider
        ? {
            ...(model ? { model } : {}),
            ...(effort ? { reasoning_effort: effort } : {}),
            ...(provider ? { model_provider: provider } : {}),
          }
        : undefined;
    setMembers(
      members.map((value) =>
        value.id === member.id ? { ...value, runtime_options } : value,
      ),
    );
  };
  const save = async () => {
    if (!valid || blocked || submitted.current) return;
    submitted.current = true;
    setBusy(true);
    setError(null);
    setVersionNote("");
    const definition = {
      id,
      name: name.trim(),
      members,
      supervisor_member_id: supervisor,
    };
    try {
      const result = squad
        ? await mutate(
            "squads.update",
            { squad_id: id, expected_revision: revision, definition },
            tr("保存编队 ", "Save squad ") + name,
          )
        : await mutate("squads.create", definition, tr("创建编队 ", "Create squad ") + name);
      onSaved(result);
    } catch (caught) {
      setError(toApiError(caught));
    } finally {
      setBusy(false);
      submitted.current = false;
    }
  };
  const rereadVersion = async () => {
    setBusy(true);
    try {
      const latest = await read("squads.get", { squad_id: id });
      if (latest.archived) {
        setArchived(true);
        setVersionNote(tr("此编队已归档，不能继续编辑。", "This squad is archived and cannot be edited."));
        return;
      }
      setRevision(latest.revision);
      setError(null);
      setVersionNote(
        tr("已读取最新版本，你的编辑仍保留。请核对成员和主管后再保存。", "Latest version loaded. Your edits are preserved. Check the members and lead before saving."),
      );
      history.reload();
    } catch (caught) {
      setError(toApiError(caught));
    } finally {
      setBusy(false);
    }
  };
  const filtered = (profiles.data ?? []).filter(
    (profile) =>
      (!profile.archived_at || selected.has(profile.id)) &&
      (!search ||
        [profile.name, profile.provider, profile.node_id].some((value) =>
          value.toLowerCase().includes(search.toLowerCase()),
        )),
  );
  return (
    <Dialog
      open
      wide
      layout="fixed"
      height="lg"
      onClose={() => {
        if (!busy) onClose();
      }}
      title={squad ? tr("编辑编队", "Edit squad") : tr("新建编队", "New squad")}
      onSubmit={() => void save()}
      footer={
        <>
          <span className="sq-editor-footer-note">
            {members.length
              ? tr(`${members.length} 位成员`, `${members.length} members`)
              : tr("选择成员，并指定主管", "Choose members and appoint a lead")}
          </span>
          <Button onClick={onClose} disabled={busy}>{tr("取消", "Cancel")}</Button>
          <Button
            variant="primary"
            busy={busy}
            disabled={
              !valid || Boolean(versionNote.includes(tr("已归档", "Archived")))
            }
            onClick={() => void save()}
          >
            {squad ? tr("保存修改", "Save changes") : tr("保存编队", "Save squad")}
          </Button>
        </>
      }
    >
      <div className="sq-editor">
        <Field label={tr("编队名称", "Squad name")}>
          <input
            className="input"
            autoFocus
            value={name}
            maxLength={200}
            placeholder={tr("例如：产品开发组", "For example: Product team")}
            disabled={blocked}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <div className="sq-editor-step">
          <span>01</span>
          <h3>{tr("选择成员", "Choose members")}</h3>
          <small>{tr("每个 Agent 加入一次", "Add each Agent once")}</small>
        </div>
        {profiles.loading && !profiles.data ? (
          <Loading label={tr("读取成员档案", "Loading Agent profiles")} />
        ) : null}
        <ErrorNote error={profiles.error} onRetry={profiles.reload} />
        <ErrorNote error={history.error} onRetry={history.reload} />
        {profiles.data &&
        !profiles.data.some((profile) => !profile.archived_at) ? (
          <Notice title={tr("还没有可用成员", "No available members")}>{tr("先到「成员档案」登记 Agent。", "Register an Agent in Members first.")}</Notice>
        ) : null}
        {(profiles.data?.length ?? 0) > 6 ? (
          <input
            className="input"
            aria-label={tr("搜索成员", "Search members")}
            placeholder={tr("搜索名称、Agent 或节点", "Search name, Agent, or node")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        ) : null}
        <div className="sq-editor-picks">
          {filtered.map((profile) => {
            const checked = selected.has(profile.id);
            return (
              <button
                type="button"
                key={profile.id}
                className="sq-editor-pick"
                data-selected={checked ? "1" : "0"}
                aria-pressed={checked}
                disabled={
                  blocked ||
                  (!checked &&
                    (Boolean(profile.archived_at) ||
                      members.length >= 32 ||
                      Boolean(squad && !history.data)))
                }
                onClick={() => toggle(profile)}
              >
                <Avatar
                  seedId={profile.id}
                  state={profile.archived_at ? "disconnected" : "standby"}
                  appearance={
                    appearances.data?.find(
                      (item) => item.agent_profile_id === profile.id,
                    )?.appearance
                  }
                  size={42}
                  label={profile.name}
                />
                <span className="sq-editor-pick-name">
                  <b>{profile.name}</b>
                  <small>
                    {providerLabel[profile.provider] ?? profile.provider} ·{" "}
                    {profile.node_id === "local" ? tr("本机", "Local") : profile.node_id}
                    {profile.archived_at ? tr(" · 已归档", " · Archived") : ""}
                  </small>
                </span>
                <span className="sq-editor-check" aria-hidden="true">
                  <Icon name={checked ? "check" : "plus"} size={12} strokeWidth={2} />
                </span>
              </button>
            );
          })}
        </div>
        {profiles.data &&
          members
            .filter((member) => !profileMap.has(member.agent_profile_id))
            .map((member) => (
              <Notice
                key={member.id}
                tone="wait"
                title={tr("成员档案不可用", "Agent profile unavailable")}
                action={
                  <Button
                    small
                    disabled={blocked}
                    onClick={() => {
                      setMembers(
                        members.filter((item) => item.id !== member.id),
                      );
                      if (supervisor === member.id) setSupervisor("");
                    }}
                  >{tr("移除", "Remove")}</Button>
                }
              >
                {member.agent_profile_id}
              </Notice>
            ))}
        <div className="sq-editor-step">
          <span>02</span>
          <h3>{tr("指定主管", "Choose a lead")}</h3>
          <small>{tr("负责编队任务的分工与协调", "Coordinates the squad and assigns work")}</small>
        </div>
        {!members.length ? (
          <p className="sq-editor-empty">{tr("选好成员后，在这里指定主管。", "Choose members, then appoint a lead here.")}</p>
        ) : (
          <div className="sq-editor-roster">
            {members.map((member) => {
              const profile = profileMap.get(member.agent_profile_id);
              const leader = supervisor === member.id;
              return (
                <div
                  key={member.id}
                  className="sq-editor-member"
                  data-lead={leader ? "1" : "0"}
                >
                  <div className="sq-editor-member-top">
                    <Avatar
                      seedId={member.agent_profile_id}
                      state={profile?.archived_at ? "disconnected" : "standby"}
                      appearance={
                        appearances.data?.find(
                          (item) =>
                            item.agent_profile_id === member.agent_profile_id,
                        )?.appearance
                      }
                      size={32}
                      label={profile?.name ?? tr("成员", "Member")}
                    />
                    <b className="grow">
                      {profile?.name ?? member.agent_profile_id}
                    </b>
                    <button
                      type="button"
                      className="sq-editor-lead"
                      aria-pressed={leader}
                      disabled={blocked || Boolean(profile?.archived_at)}
                      onClick={() => setSupervisor(member.id)}
                    >
                      <span aria-hidden="true">{leader ? "●" : "○"}</span>
                      {leader ? tr("主管", "Lead") : tr("设为主管", "Make lead")}
                    </button>
                  </div>
                  <div className="sq-editor-model-line">
                    <span>
                      {member.runtime_options?.model ?? tr("跟随 Agent", "Agent default")}
                      {member.runtime_options?.reasoning_effort
                        ? " · " + member.runtime_options.reasoning_effort
                        : ""}
                    </span>
                    <Button
                      small
                      variant="quiet"
                      disabled={
                        blocked || !profile || Boolean(profile.archived_at)
                      }
                      onClick={() =>
                        setExpanded(expanded === member.id ? null : member.id)
                      }
                    >
                      {expanded === member.id ? tr("收起模型设置", "Hide model settings") : tr("模型设置", "Model settings")}
                    </Button>
                  </div>
                  {expanded === member.id && profile ? (
                    <div className="sq-editor-model">
                      <ModelOptions
                        profile={profile}
                        model={member.runtime_options?.model ?? ""}
                        modelProvider={
                          member.runtime_options?.model_provider ?? undefined
                        }
                        effort={member.runtime_options?.reasoning_effort ?? ""}
                        disabled={blocked}
                        onChange={(model, effort, provider) =>
                          updateOptions(member, model, effort, provider)
                        }
                      />
                    </div>
                  ) : null}
                  {profile?.archived_at ? (
                    <span className="sq-editor-warning">{tr("此档案已归档，请移除后保存。", "This profile is archived. Remove it before saving.")}</span>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
        {members.length && !supervisor ? (
          <span className="sq-editor-validation" role="status">{tr("请指定一位主管", "Choose a lead")}</span>
        ) : null}
        <ErrorNote error={error} onDismiss={() => setError(null)} />
        {error?.code === "VERSION_CONFLICT" && !error.uncertain ? (
          <Button
            small
            icon="refresh"
            onClick={() => void rereadVersion()}
            disabled={busy}
          >{tr("读取最新版本，保留我的编辑", "Load latest version and keep my edits")}</Button>
        ) : null}
        {versionNote ? <Notice tone="wait">{versionNote}</Notice> : null}
      </div>
    </Dialog>
  );
}
