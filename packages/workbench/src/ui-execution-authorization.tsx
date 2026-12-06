import {useState} from 'react';
import {read} from './lib-api.ts';
import {href,useResource} from './lib-hooks.ts';
import {useOnChange} from './lib-hooks2.ts';
import {useProjectTick} from './lib-store.ts';
import {clock} from './lib-format.ts';
import {t,useLocale} from './lib-i18n.ts';
import {Button,CopyId,ErrorNote,Loading,Pill} from './ui-kit.tsx';
import {useApp} from './view-shell.tsx';

/** On-demand diagnostics only; opening a record never changes tool authority. */
export function ExecutionAuthorizationDiagnostic({projectId,grantId}:{projectId:string;grantId:string}) {
  useLocale();
  const [open,setOpen]=useState(false);
  return <details className="execution-authorization-diagnostic" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary className="h3" style={{cursor:'pointer'}}>{t('执行凭据诊断','Execution credential diagnostics')}</summary>
    {open?<AuthorizationReading key={projectId+':'+grantId} projectId={projectId} grantId={grantId}/>:null}
  </details>;
}

function AuthorizationReading({projectId,grantId}:{projectId:string;grantId:string}){
  useLocale();
  const {projectTick:appProjectTick}=useApp();
  const projectTick=useProjectTick(projectId,appProjectTick);
  const reading=useResource('grant-diagnostic:'+projectId+':'+grantId,signal=>
    read('grants.get',{project_id:projectId,grant_id:grantId},signal));
  useOnChange(()=>reading.reload(),[projectTick]);
  const grant=reading.data;
  const reasons:Record<string,string>={
    session_finished:t('本轮完成后自动收回','Automatically withdrawn after turn completion'),
    session_cancelled:t('停止回复后收回','Withdrawn when the reply stopped'),
    session_lost:t('连接中断后收回','Withdrawn after connection loss'),
    host_closed:t('应用关闭后收回','Withdrawn when the application closed'),
    owner_revoked:t('已手动收回','Manually withdrawn'),
    permission_changed:t('执行范围变更后收回','Withdrawn after the execution scope changed'),
    authorization_invalid:t('执行凭据信息失效','Execution credential became invalid'),
    legacy_unknown:t('旧记录未注明原因','Reason unavailable in the legacy record'),
  };
  const modes:Record<string,string>={read:t('读取','Read'),edit:t('修改','Edit'),execute:t('执行','Execute')};
  const expired=grant?.expires_at?Date.parse(grant.expires_at)<=Date.now():false;
  return <div className="stack tight" style={{marginTop:12}}>
    <div className="row"><span className="muted grow">{t('由会话自动维护，用于核对这次执行的归属和状态。','Managed automatically by the session; identifies this execution and its status.')}</span>
      <Button small variant="quiet" icon="refresh" busy={reading.loading} onClick={reading.reload}>{t('刷新诊断','Refresh diagnostics')}</Button></div>
    <dl className="kv">
      <dt>{t('凭据编号','Credential ID')}</dt><dd><CopyId value={grantId}/></dd>
      {grant?<>
        <dt>{t('执行会话','Execution session')}</dt><dd><a className="mono" href={href({project:projectId,view:'sessions',item:grant.session_id})}>{grant.session_id}</a></dd>
        <dt>{t('状态','Status')}</dt><dd><Pill tone={grant.revoked||expired?'muted':'active'}>
          {grant.revoked?t('已失效','Inactive'):expired?t('已过期','Expired'):t('有效','Active')}</Pill></dd>
        {grant.revoked?<><dt>{t('收回原因','Withdrawal reason')}</dt><dd>{reasons[grant.revocation_reason??'']??grant.revocation_reason??t('未记录','Not recorded')}</dd></>:null}
        <dt>{t('执行范围','Execution scope')}</dt><dd>{grant.modes.map(mode=>modes[mode]??mode).join(' / ')}</dd>
        {grant.command_profiles.length?<><dt>{t('命令配置','Command profiles')}</dt><dd>{grant.command_profiles.join(', ')}</dd></>:null}
        {!grant.revoked?<>
          <dt>{t('维护方式','Lifetime management')}</dt><dd>{grant.session_managed?t('随本轮执行生效，结束或停止后收回','Active for this execution; withdrawn when it ends or stops'):t('按记录期限生效','Uses the recorded lifetime')}</dd>
          {grant.expires_at?<><dt>{t('当前到期时间','Current expiry')}</dt><dd>{clock(grant.expires_at)}</dd></>:null}
        </>:null}
      </>:null}
    </dl>
    {reading.error?<ErrorNote error={reading.error} onRetry={reading.reload}/>:reading.loading&&!grant?<Loading label={t('读取执行凭据','Loading execution credential')}/>:grant===null?<p className="muted">{t('没有保留这条凭据的详细资料，原操作记录仍可查看。','Credential details are no longer retained; the original operation record remains available.')}</p>:null}
  </div>;
}
