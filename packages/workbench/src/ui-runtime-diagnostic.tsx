import { t, useLocale } from './lib-i18n.ts';
import { href, useRoute } from './lib-hooks.ts';
import { toast } from './lib-store.ts';
import {
  compatibilityLabel, runtimeDiagnosticFacts, runtimeDiagnosticText, runtimeNeedsPreflight, submissionStateText,
  type RuntimeDiagnostic,
} from './lib-runtime-diagnostic.ts';
import { copyText } from './ui-file-refs.tsx';
import { Button, Pill } from './ui-kit.tsx';
import './styles-runtime-diagnostic.css';

function CopyDiagnostic({ diagnostic }: { diagnostic: RuntimeDiagnostic }) {
  return <Button small variant="quiet" icon="copy"
    onClick={() => void copyText(runtimeDiagnosticText(diagnostic)).then(() => toast(t('已复制诊断信息', 'Diagnostics copied'), 'ok'))}>
    {t('复制诊断信息', 'Copy diagnostics')}</Button>;
}

function Facts({ diagnostic }: { diagnostic: RuntimeDiagnostic }) {
  return <dl className="runtime-diag-facts">
    {runtimeDiagnosticFacts(diagnostic).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    {diagnostic.diagnostic_id ? <div><dt>{t('诊断编号', 'Diagnostic ID')}</dt><dd>{diagnostic.diagnostic_id}</dd></div> : null}
  </dl>;
}

/** L2 of an expanded runtime error: structured facts, submission state and the next step. */
export function RuntimeDiagnosticDetail({ diagnostic }: { diagnostic: RuntimeDiagnostic }) {
  useLocale();
  const [route] = useRoute();
  return <div className="runtime-diag" data-submission={diagnostic.submission_state}>
    {diagnostic.reason ? <p className="runtime-diag-reason">{diagnostic.reason}</p> : null}
    <Facts diagnostic={diagnostic} />
    <p className="runtime-diag-submission">{submissionStateText(diagnostic.submission_state)}</p>
    <div className="runtime-diag-actions">
      <CopyDiagnostic diagnostic={diagnostic} />
      {runtimeNeedsPreflight(diagnostic) ? <a className="btn sm quiet" href={href({ project: route.project, view: 'agents', item: null })}>
        {t('前往成员档案检查兼容性', 'Check compatibility in Agents')}</a> : null}
    </div>
  </div>;
}

const tone = { compatible: 'accepted', unverified: 'unknown', incompatible: 'bad' } as const;

/** Shared by the Agent diagnostics tab and the no-model compatibility preflight. */
export function RuntimeCompatibilityCard({ diagnostic }: { diagnostic: RuntimeDiagnostic }) {
  useLocale();
  const status = diagnostic.compatibility ?? 'unverified';
  return <section className="runtime-compat" data-status={status} aria-label={t('运行环境兼容性', 'Runtime compatibility')}>
    <div className="runtime-compat-head">
      <b>{t('运行环境兼容性', 'Runtime compatibility')}</b>
      <Pill tone={tone[status]}>{compatibilityLabel(status)}</Pill>
    </div>
    {diagnostic.reason ? <p className="runtime-diag-reason">{diagnostic.reason}</p> : null}
    <Facts diagnostic={diagnostic} />
    <div className="runtime-diag-actions"><CopyDiagnostic diagnostic={diagnostic} /></div>
  </section>;
}
