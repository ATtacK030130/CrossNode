import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { fail, id } from '../../contracts/src/index.ts';
import { permissionModeSchema, permissionAuthorization, type PermissionMode } from '../../contracts/src/permissions.ts';
import type { TeamMember, TeamRecord, TeamScope } from '../../teams/src/contracts.ts';
import type { TeamService } from './team-service.ts';
import type { Host } from '../../p0-host/src/host.ts';
import { defaultNativeControls } from '../../agent-host/src/native-controls.ts';
import { narrowTeamScope } from './team-scheduler.ts';
import { canonical } from '../../p0-host/src/hash.ts';

const permissionRank = {read_only:0,ask:1,auto:2,full_access:3};
/** Compare execution authority, not model job labels. */
export function teamPermissionNarrows(current: Pick<TeamScope,'modes'|'permission_mode'|'command_profiles'|'approval_tools'>, next: TeamScope) {
  if(current.modes.some(mode=>!next.modes.includes(mode)))return true;
  if(current.permission_mode && next.permission_mode && permissionRank[next.permission_mode]<permissionRank[current.permission_mode])return true;
  if(!current.permission_mode && next.permission_mode && next.permission_mode!=='full_access')return true;
  if(current.command_profiles.some(command=>!next.command_profiles.includes(command)) && next.permission_mode!=='full_access')return true;
  return next.approval_tools.some(tool=>!current.approval_tools.includes(tool)) && next.permission_mode!=='full_access';
}

export const teamPermissionProcedures = {
  'teams.permissions.update': z.object({team_id:id,expected_revision:z.number().int().positive(),permission_mode:permissionModeSchema,full_access_confirmed:z.boolean().default(false)}).strict(),
} as const;

export class TeamPermissions {
  private db:DatabaseSync;
  private teams:TeamService;
  private host:(projectId:string)=>Host;
  constructor(db:DatabaseSync,teams:TeamService,host:(projectId:string)=>Host) {
    this.db=db;this.teams=teams;this.host=host;
    db.exec('CREATE TABLE IF NOT EXISTS team_permissions(team_id TEXT PRIMARY KEY,mode TEXT NOT NULL,revision INTEGER NOT NULL,updated_at TEXT NOT NULL)');
  }
  mode(team:TeamRecord):PermissionMode|'legacy' {
    const saved=this.db.prepare('SELECT mode FROM team_permissions WHERE team_id=?').get(team.definition.id);
    if(saved)return permissionModeSchema.parse(saved.mode);
    const modes=[...new Set(team.definition.members.map(m=>m.scope.permission_mode))];
    const scopes=new Set(team.definition.members.map(member=>canonical(member.scope)));
    return modes.length===1 && modes[0] && scopes.size===1 ? modes[0] : 'legacy';
  }
  scope(team:TeamRecord,member:TeamMember):TeamScope {
    const saved=this.db.prepare('SELECT mode FROM team_permissions WHERE team_id=?').get(team.definition.id);
    if(!saved)return member.scope;
    const mode=permissionModeSchema.parse(saved.mode);
    const host=this.host(team.definition.project_id);
    return {...member.scope,...permissionAuthorization(mode,host.config.command_profiles.map(p=>p.id))};
  }
  view(team:TeamRecord) {
    const mode=this.mode(team);
    // Reading persisted conversations remains possible while a project is closed.
    let execution_node_id='';
    let host:Host|undefined;
    try {host=this.host(team.definition.project_id);execution_node_id=host.config.node_id;} catch {}
    const members=team.definition.members.map(member=>{
      const profile=this.teams.ports.profiles.get(member.agent_profile_id);
      const selected=mode==='legacy'?member.scope.permission_mode:mode;
      const saved=this.db.prepare('SELECT mode FROM team_permissions WHERE team_id=?').get(team.definition.id);
      const scope=host?this.scope(team,member):saved?{...member.scope,...permissionAuthorization(permissionModeSchema.parse(saved.mode),member.scope.command_profiles)}:member.scope;
      return {member_id:member.id,name:profile.name,provider:profile.provider,node_id:profile.node_id,
        modes:scope.modes,command_profiles:scope.command_profiles,
        native_controls:selected && !(profile.provider === 'claude' && selected === 'read_only') ? defaultNativeControls(profile.provider,selected) : null,
        bridge_permission:selected ?? 'legacy',implementation:selected && !(profile.provider === 'claude' && selected === 'read_only') ? 'native':'execution_scope'};
    });
    const pending_effect=this.teams.store.jobs(team.definition.id).some(job=>{
      if(!job.grant_id || !['starting','running'].includes(job.status))return false;
      const member=team.definition.members.find(item=>item.id===job.member_id);
      if(!member)return false;
      if(!host)return false;
      const grant=host.config.grants.find(item=>item.id===job.grant_id);
      if(!grant)return false;
      let expected:TeamScope;
      try {expected=narrowTeamScope({...member,scope:this.scope(team,member)},job);}
      catch(error) {if((error as {code?:string}).code==='SCOPE_DENIED')return true;throw error;}
      return grant.permission_mode!==expected.permission_mode || canonical([...grant.modes].sort())!==canonical([...expected.modes].sort()) ||
        canonical([...(grant.command_profiles??[])].sort())!==canonical([...expected.command_profiles].sort()) ||
        canonical([...(grant.approval_tools??[])].sort())!==canonical([...expected.approval_tools].sort());
    });
    return {mode,scope:mode==='full_access'?'execution_node' as const:'project' as const,pending_effect,execution_node_id,members};
  }
  /** Retire unexecuted requests left by the old full_access -> auto execute bug.
   * Never approve/replay an operation or change the grant of a running model. */
  async reconcileLegacyExecuteApprovals(host: Host) {
    const projectId = host.config.workspace.id;
    const repaired: Array<{team_id:string;job_id:string;grant_id:string;operation_ids:string[]}> = [];
    for (const team of this.teams.store.list({ project_id: projectId })) {
      const policy = this.db.prepare('SELECT mode,updated_at FROM team_permissions WHERE team_id=?').get(team.definition.id);
      if (policy?.mode !== 'full_access') continue;
      for (const job of this.teams.store.jobs(team.definition.id)) {
        if (job.kind === 'supervisor' || job.access !== 'execute' || !job.session_id || !job.grant_id || !['succeeded','failed','cancelled'].includes(job.status)) continue;
        const session = this.db.prepare('SELECT status,created_at FROM agent_sessions WHERE id=? AND grant_id=? AND project_id=?')
          .get(job.session_id, job.grant_id, projectId);
        if (!session || !['succeeded','failed','cancelled'].includes(String(session.status)) || String(policy.updated_at) > String(session.created_at)) continue;
        const grant = host.config.grants.find(grant => grant.id === job.grant_id && grant.session_id === job.session_id);
        if (grant?.permission_mode !== 'auto') continue;
        const pending = host.store.pendingApprovals().filter(item => item.grant_id === grant.id);
        if (!pending.length || pending.some(item => {
          const envelope = host.store.approvalEnvelope(item.operation_id);
          return item.approval_state !== 'pending' || item.operation_status !== 'awaiting_approval' || item.execution_state !== 'pending' || item.tool !== 'commands_exec' ||
            !envelope || envelope.origin !== 'agent_request' || envelope.grant.permission_mode !== 'auto' || envelope.grant.id !== grant.id || envelope.grant.session_id !== job.session_id || envelope.grant.workspace_id !== projectId;
        })) continue;
        const reason = host.store.revocationReason(grant.id);
        if (reason && !['session_finished','session_lost','host_closed'].includes(reason)) continue;
        await host.revokeGrant(grant.id, 'permission_changed');
        repaired.push({ team_id: team.definition.id, job_id: job.id, grant_id: grant.id, operation_ids: pending.map(item => item.operation_id) });
      }
    }
    return repaired;
  }
  async update(input:z.infer<(typeof teamPermissionProcedures)['teams.permissions.update']>) {
    const team=this.teams.store.get(input.team_id);
    if(team.revision!==input.expected_revision)fail('VERSION_CONFLICT','The team changed; reload before changing permissions.');
    if(team.status==='cancelled')fail('INVALID_REQUEST','Cancelled teams cannot change execution permissions.');
    if(this.mode(team)===input.permission_mode)return this.teams.get(input.team_id);
    const host=this.host(team.definition.project_id);
    const stopJobs=this.teams.store.jobs(input.team_id).filter(job=>{
      const grant=host.config.grants.find(item=>item.id===job.grant_id);
      const member=team.definition.members.find(item=>item.id===job.member_id);
      if(!member || (!grant && !['starting','running'].includes(job.status)))return false;
      const next={...member.scope,...permissionAuthorization(input.permission_mode,host.config.command_profiles.map(item=>item.id))};
      let expected:TeamScope;
      try {expected=narrowTeamScope({...member,scope:next},job);}
      catch(error) {if((error as {code?:string}).code==='SCOPE_DENIED')return true;throw error;}
      const current=grant??narrowTeamScope({...member,scope:this.scope(team,member)},job);
      return teamPermissionNarrows({...current,command_profiles:current.command_profiles??[],approval_tools:current.approval_tools??[]},expected);
    }).map(job=>job.id);
    return this.teams.withPermissionUpdate(input.team_id,async()=>{
      this.db.exec('SAVEPOINT team_permission_change');
      try {
        this.db.prepare('INSERT INTO team_permissions VALUES(?,?,1,?) ON CONFLICT(team_id) DO UPDATE SET mode=excluded.mode,revision=revision+1,updated_at=excluded.updated_at')
          .run(input.team_id,input.permission_mode,new Date().toISOString());
        const current=this.teams.store.get(input.team_id);
        this.teams.store.permissionsChanged(input.team_id,current.revision,{permission_mode:input.permission_mode,execution_node_id:this.host(team.definition.project_id).config.node_id});
        this.db.exec('RELEASE team_permission_change');
      } catch(error) {this.db.exec('ROLLBACK TO team_permission_change');this.db.exec('RELEASE team_permission_change');throw error;}
      return this.teams.get(input.team_id);
    },stopJobs);
  }
}
