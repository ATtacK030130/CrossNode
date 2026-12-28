import { useLocale, t } from './lib-i18n.ts';
import { useState } from 'react';
import { mutate, newId, read } from './lib-api.ts';
import { useFeature } from './lib-caps.ts';
import { examplePaths, useLocalPlatform } from './lib-platform-paths.ts';
import type { Project } from './lib-types.ts';
import { isAbsolutePath } from './ui-forms.tsx';
import { Pebble } from './ui-avatar.tsx';
import { useProjectColors } from './lib-project-colors.ts';
import { Button, Dialog, Empty, ErrorNote, Field, useAction } from './ui-kit.tsx';
import { useApp } from './view-shell.tsx';
import { useScratchChat } from './ui-scratch-chat.ts';
import { useContextMenuState } from './ui-context-menu.tsx';
import { projectMenu, ProjectActionDialog, ProjectRowMenu, ProjectSettingsDialog, type ProjectAction } from './ui-project-actions.tsx';
import './styles-projects.css';

const folderName = (value: string) => value.trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop()?.slice(0, 100) ?? '';

export function ProjectsView() {
  useLocale();
  const { projects, project, route, go, reloadProjects, projectLifecycle } = useApp();
  const projectColors = useProjectColors(projects);
  const action = useAction();
  const scratch = useScratchChat();
  const [management, setManagement] = useState<Project | null>(null);
  const [settingsProject, setSettingsProject] = useState<Project | null>(null);
  const cardMenu = useContextMenuState();
  const menuBusy = !!action.busy || !!management || !!settingsProject;
  const showOpen = route.item === 'new';
  const openDialog = () => go({ view: 'projects', item: 'new' });
  const enter = async (target: Project) => {
    if (action.busy) return;
    if (!target.open) {
      const opened = await action.run(target.id, () =>
        mutate('projects.open', { project_id: target.id }, t("打开项目 ", "Open project ") + target.name), t("项目已打开", "Project opened"));
      if (!opened) return;
      projectLifecycle?.restored(target.id);
      reloadProjects();
    }
    go({ project: target.id, view: 'sessions', item: null });
  };
  const manage = (target: Project, kind: ProjectAction) => {
    if (kind === 'open') { void enter(target); return; }
    if (kind === 'settings') { setSettingsProject(target); return; }
    setManagement(target);
  };
  const managed = (target: Project) => {
    setManagement(null);
    if (projectLifecycle) { projectLifecycle.removed(target.id); return; }
    reloadProjects();
    if (target.id === project?.id) go({ project: projects.find(item => item.id !== target.id && item.open)?.id ?? null, view: 'projects', item: null });
  };
  return <div className="page projects-page">
    <header className="page-head">
      <div className="titles"><h1 className="h1">{t("项目管理", "Projects")}</h1><p className="lede">{projects.length}{t("个项目", " projects")}</p></div>
      <Button variant="primary" icon="plus" onClick={openDialog} disabled={!!action.busy}>{t("打开项目", "Open project")}</Button>
    </header>
    <ErrorNote error={action.error} />
    {projects.length ? <section className="project-catalog" aria-label={t("项目列表", "Project list")}>
      {projects.map(target => <article className="project-catalog-item" key={target.id} aria-label={target.name} data-current={target.id === project?.id || undefined}
        onContextMenu={event => {
          const more = event.currentTarget.querySelector<HTMLElement>('.project-more');
          cardMenu.show(event, projectMenu(target, { onAction: manage, busy: menuBusy }), { origin: more });
        }}>
        <span className="project-catalog-avatar" aria-hidden="true"><Pebble seedId={target.id} tone={projectColors[target.id]} state={target.open ? 'standby' : 'paused'} size={40} /></span>
        <div className="project-catalog-info">
          <div className="project-catalog-title"><h2>{target.name}</h2>{target.id === project?.id && <span className="tag">{t("当前项目", "Current")}</span>}</div>
          <p className="project-catalog-root mono">{target.root}</p>
          <div className="project-catalog-meta"><span>{t("执行节点", "Execution node ")}<span className="mono">{target.node_id}</span></span><span className="project-catalog-status" data-open={target.open}><i aria-hidden="true" />{target.open ? t("已打开", "Open") : t("已关闭", "Closed")}</span></div>
        </div>
        <div className="project-catalog-actions">
          <Button small variant={target.open ? 'quiet' : 'primary'} icon={target.open ? 'chev' : 'play'} busy={action.busy === target.id} disabled={!!action.busy} onClick={() => void enter(target)}>{target.open ? t("进入项目", "Go to project") : t("打开项目", "Open project")}</Button>
          <ProjectRowMenu project={target} menu={{ onAction: manage }} disabled={menuBusy}/>
        </div>
      </article>)}
    </section> : <div className="panel pad"><Empty title={t("还没有项目", "No projects yet")} action={<div className="row" style={{ justifyContent: 'center' }}><Button variant="primary" icon="plus" onClick={openDialog}>{t("打开项目", "Open project")}</Button><Button busy={scratch.busy} disabled={!scratch.available} onClick={scratch.start}>{t("直接开始对话", "Start a chat")}</Button></div>}>{t("选择一个项目文件夹，开始工作；也可以不选文件夹，直接在「No folder」里聊。", "Choose a project folder to get started, or start a chat without one in No folder.")}</Empty><ErrorNote error={scratch.error} /></div>}
    {cardMenu.element}
    {showOpen && <OpenProjectDialog onClose={() => go({ view: 'projects', item: null })} onDone={(id) => { projectLifecycle?.restored(id); reloadProjects(); go({ project: id, view: 'sessions', item: null }); }} />}
    {management && <ProjectActionDialog key={`project-action:${management.id}`}
      project={management} onClose={() => setManagement(null)} onSuccess={managed}
      onStart={target => projectLifecycle?.removing(target.id)}
      onFailure={(target, error) => projectLifecycle?.removalFailed(target.id, error.uncertain)}/>}
    {settingsProject && <ProjectSettingsDialog key={`project-settings:${settingsProject.id}`}
      project={settingsProject}
      onClose={() => setSettingsProject(null)}
      onSaved={() => {
        setSettingsProject(null);
        reloadProjects();
      }}/>}
  </div>;
}

function OpenProjectDialog({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  useLocale();
  const localPaths = examplePaths(useLocalPlatform());
  const [projectId] = useState(() => newId('project'));
  const [root, setRoot] = useState('');
  const [name, setName] = useState('');
  const action = useAction();
  const picker = useFeature('local_file_picker');
  const absolute = isAbsolutePath(root.trim());
  const displayName = name.trim() || folderName(root) || t("未命名项目", "Untitled project");
  const submit = async () => {
    if (action.busy || action.error?.uncertain || !absolute) return;
    const result = await action.run('register', () => mutate('projects.register', { id: projectId, name: displayName, root: root.trim() }, t("打开项目 ", "Open project ") + displayName), t("项目已打开", "Project opened"));
    if (result) onDone(result.id);
  };
  const browse = async () => {
    if (action.busy) return;
    const selected = await action.run('browse', () => read('system.select_file', { kind: 'directory' }));
    if (selected && !selected.cancelled && selected.path) setRoot(selected.path);
  };
  return <Dialog open title={t("打开项目", "Open project")} description={t("选择此电脑上已有的项目文件夹。", "Choose an existing project folder on this computer.")} onClose={() => { if (!action.busy) onClose(); }} onSubmit={() => void submit()} footer={<>
    <Button variant="quiet" onClick={onClose} disabled={!!action.busy}>{t("取消", "Cancel")}</Button>
    <Button type="submit" variant="primary" busy={action.busy === 'register'} disabled={!absolute || !!action.busy || !!action.error?.uncertain}>{t("打开项目", "Open project")}</Button>
  </>}>
    <div className="stack">
      <Field label={t("项目文件夹", "Project folder")} error={root.trim() && !absolute ? t("请输入文件夹的完整路径", "Enter the full folder path") : undefined}>
        <input className="input mono" value={root} onChange={event => setRoot(event.target.value)} placeholder={localPaths.projectFolder} autoFocus disabled={!!action.busy || !!action.error?.uncertain} />
      </Field>
      {picker.flag === true && <Button className="project-folder-browse" icon="search" busy={action.busy === 'browse'} disabled={!!action.busy || !!action.error?.uncertain} onClick={() => void browse()}>{t("选择文件夹", "Choose folder")}</Button>}
      <Field label={t("项目名称（可选）", "Project name (optional)")}>
        <input className="input" value={name} onChange={event => setName(event.target.value)} maxLength={100} placeholder={folderName(root) || t("默认使用文件夹名称", "Defaults to the folder name")} disabled={!!action.busy || !!action.error?.uncertain} />
      </Field>
      <ErrorNote error={action.error} />
    </div>
  </Dialog>;
}
