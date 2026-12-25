import { useEffect, useId, useRef, useState } from 'react';
import {
  validateElicitationResponse,
  type Elicitation,
  type ElicitationField,
  type ElicitationResponse,
} from '../../contracts/src/elicitation-response.ts';
import type { UserInputRecord } from '../../contracts/src/user-input.ts';
import { forgetIntent, intents, mutate, replayIntent } from './lib-api.ts';
import {
  elicitationDraftResponse,
  elicitationFieldNames,
  elicitationOptions,
  elicitationUrlTarget,
  initialElicitationDrafts,
  invalidElicitationFields,
  type ElicitationDrafts,
  type ElicitationFieldDraft,
} from './lib-elicitation.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import { useStore } from './lib-store.ts';
import { keepsUnsent } from './lib-unsent.ts';
import { currentQuestionRecord } from './lib-user-questions.ts';
import { Button, ErrorNote, Notice, useAction } from './ui-kit.tsx';
import './styles-elicitation.css';
import { Select } from './ui-select.tsx';

// Like ordinary question drafts, these survive conversation switches in memory only.
// URL requests never enter this map; neither signed URLs nor answers go to localStorage.
const drafts = new Map<string, ElicitationDrafts>();
keepsUnsent(() => drafts.size > 0);

export function ElicitationCard({ record, name, onChanged }: {
  record: UserInputRecord & { elicitation: Elicitation };
  name: string;
  onChanged: () => void;
}) {
  useLocale();
  const request = record.elicitation;
  const domId = useId();
  const draftKey = record.project_id + ':' + record.id;
  const [values, setValues] = useState<ElicitationDrafts>(() => request.mode === 'form'
    ? drafts.get(draftKey) ?? initialElicitationDrafts(request.requested_schema) : {});
  const [settled, setSettled] = useState<UserInputRecord | null>(null);
  const [validation, setValidation] = useState<string | null>(null);
  const [invalidFields, setInvalidFields] = useState<string[]>([]);
  const submitting = useRef(false);
  const action = useAction();
  const current = currentQuestionRecord(record, settled);
  const pending = current.status === 'pending';
  const savedIntents = useStore(intents);
  const unresolved = savedIntents.filter(intent =>
    intent.method === 'questions.respond' && intent.error &&
    (intent.params as { question_id?: string }).question_id === record.id &&
    (intent.params as { project_id?: string }).project_id === record.project_id);
  const locked = !!action.busy || unresolved.length > 0;
  const target = request.mode === 'url' ? elicitationUrlTarget(request.url) : null;
  const responseAction = current.elicitation_response?.action ?? (current.status === 'cancelled' ? 'cancel' : 'accept');
  const webCompleted=request.mode==='url'&&responseAction==='accept'&&current.elicitation_completion?.status==='completed';
  const unresolvedRef = useRef(unresolved);
  unresolvedRef.current = unresolved;
  const unresolvedCount = unresolved.length;
  useEffect(() => {
    if (pending && request.mode === 'form') drafts.set(draftKey, values);
    else drafts.delete(draftKey);
    if (!pending) for (const intent of unresolvedRef.current) forgetIntent(intent.requestId);
  }, [draftKey, pending, values, request.mode, unresolvedCount]);

  const update = (fieldName: string, change: Partial<ElicitationFieldDraft>) => {
    setValues(previous => ({ ...previous, [fieldName]: { ...previous[fieldName], ...change } }));
    setValidation(null);
    setInvalidFields(previous => previous.filter(name => name !== fieldName));
  };
  const submit = (response: ElicitationResponse) => {
    if (submitting.current || locked || !pending) return;
    // Third-party regular expressions are checked by the Host's bounded worker.
    try { validateElicitationResponse(request, response, { checkPatterns: false }); }
    catch {
      setValidation(tr('请检查必填项、格式和取值范围。', 'Please check required fields, formats and value limits.'));
      setInvalidFields(request.mode === 'form' ? invalidElicitationFields(request, response) : []);
      return;
    }
    submitting.current = true;
    setValidation(null);
    setInvalidFields([]);
    void action.run(response.action, async () => {
      try {
        setSettled(await mutate('questions.respond', {
          project_id: record.project_id,
          question_id: record.id,
          response,
        }, tr('回复工具的信息请求', 'Respond to tool information request'), { project_id: record.project_id }));
      } finally {
        submitting.current = false;
        onChanged();
      }
    });
  };

  return <div className="user-question-entry elicitation-entry" data-status={current.status}>
    <article className="user-question-card elicitation-card" data-question-id={record.id} data-status={current.status}>
      <header className="user-question-heading">
        <h3 className="user-question-title" id={domId + '-title'}>
          {pending ? request.title || tr('工具需要补充信息', 'A tool needs more information')
            : webCompleted ? tr('网页操作已完成', 'Web step completed')
            : responseAction === 'accept' ? tr('已提交回复', 'Response submitted')
            : responseAction === 'decline' ? tr('已拒绝提供', 'Request declined') : tr('已取消本次请求', 'Request cancelled')}
        </h3>
        <span className="elicitation-kind">{request.mode === 'form' ? tr('填写信息', 'Form') : tr('网页操作', 'Web step')}</span>
      </header>
      <div className="elicitation-source">
        <span>{tr('请求来源', 'Requested by')}</span>
        <strong>{request.server_name}</strong>
        {request.display_name && request.display_name !== request.server_name && <span>· {request.display_name}</span>}
      </div>
      {pending ? <form className="user-question-body" noValidate onSubmit={event => {
        event.preventDefault();
        if (request.mode === 'form') submit(elicitationDraftResponse(request.requested_schema, values));
      }} onKeyDown={event => {
        // Reviewing defaults never submits implicitly; text-entry Enter and IME belong to the field.
        if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.target instanceof HTMLInputElement && event.target.type !== 'checkbox') event.preventDefault();
      }}>
        <div className="elicitation-message" id={domId + '-message'}>{request.message}</div>
        {request.description && request.description !== request.message && <p className="elicitation-description">{request.description}</p>}
        {request.mode === 'form' ? <fieldset className="elicitation-fields" disabled={locked} aria-describedby={domId + '-message'}>
          {elicitationFieldNames(request.requested_schema, request.property_order).map(fieldName => <ElicitationInput
            key={fieldName}
            id={domId + '-field-' + encodeURIComponent(fieldName)}
            field={request.requested_schema.properties[fieldName]}
            fieldName={fieldName}
            required={!!request.requested_schema.required?.includes(fieldName)}
            draft={values[fieldName]}
            invalid={invalidFields.includes(fieldName)}
            onChange={change => update(fieldName, change)}
          />)}
        </fieldset> : <div className="elicitation-web-step">
          {target ? <>
            <span className="elicitation-web-label">{tr('前往网站', 'Continue on')}</span>
            <strong className="elicitation-web-host">{target.host}</strong>
            <p>{tr('在网页中处理后，回到这里选择继续。工具会确认最终结果。', 'After using the website, return here to continue. The tool will confirm the outcome.')}</p>
            {locked ? <span className="elicitation-open-disabled">{tr('请先确认上次提交的结果', 'Resolve the previous submission first')}</span>
              : <a className="btn elicitation-open" href={target.href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
                {tr('打开 ', 'Open ')}{target.host}<span aria-hidden="true">↗</span>
              </a>}
          </> : <p role="alert">{tr('此链接无法安全打开，请拒绝或取消本次请求。', 'This link cannot be opened. Decline or cancel this request.')}</p>}
        </div>}
        {validation && <p className="elicitation-validation" role="alert">{validation}</p>}
        <footer className="user-question-footer elicitation-footer">
          <Button small variant="quiet" busy={action.busy === 'cancel'} disabled={locked} onClick={() => submit({ action: 'cancel' })}>{tr('取消', 'Cancel')}</Button>
          <Button small variant="quiet" busy={action.busy === 'decline'} disabled={locked} onClick={() => submit({ action: 'decline' })}>{tr('拒绝提供', 'Decline')}</Button>
          <Button small type={request.mode === 'form' ? 'submit' : 'button'} variant="primary" className="user-question-submit"
            busy={action.busy === 'accept'} disabled={locked || (request.mode === 'url' && !target)}
            onClick={request.mode === 'url' ? () => submit({ action: 'accept' }) : undefined}>
            {request.mode === 'form' ? tr('提交信息', 'Submit information') : tr('已处理网页，继续', 'Continue after web step')}
          </Button>
        </footer>
      </form> : <div className="elicitation-resolved">
        {responseAction === 'accept'
          ? request.mode === 'url'
            ? webCompleted
              ? tr('工具已确认网页步骤完成，后续结果以工具回复为准。', 'The tool confirmed that the web step completed. Its response will explain the outcome.')
              : tr('已通知工具继续，正在等待网页步骤完成通知。', 'The tool has been asked to continue. Waiting for its web-step completion notice.')
            : tr('补充信息已提交给工具。', 'The information was submitted to the tool.')
          : responseAction === 'decline'
            ? tr('已通知工具：你选择不提供本次信息。', 'The tool was told that you declined this request.')
            : tr('本次信息请求已取消。', 'This information request was cancelled.')}
      </div>}
    </article>
    {pending && <div className="user-question-statusline">
      <span className="user-question-dot" aria-hidden="true" />
      <span className="user-question-status" role="status">{name} · {tr('等待你的补充信息', 'Needs your input')}</span>
    </div>}
    <ErrorNote error={action.error} />
    {pending && unresolved.map(intent => <Notice key={intent.requestId} tone="unknown"
      title={tr('上次提交结果尚未确认，请先核对', 'Check the previous submission before answering again')}
      action={<div className="user-question-actions">
        <Button small disabled={!!action.busy} onClick={onChanged}>{tr('刷新状态', 'Refresh status')}</Button>
        <Button small disabled={!!action.busy} onClick={() => {
          if (submitting.current) return;
          submitting.current = true;
          void action.run(intent.requestId, async () => {
            try { setSettled((await replayIntent(intent)) as UserInputRecord); }
            finally { submitting.current = false; onChanged(); }
          });
        }}>{tr('核对原提交', 'Retry original submission')}</Button>
      </div>} />)}
  </div>;
}

function ElicitationInput({ id, fieldName, field, required, draft, invalid, onChange }: {
  id: string;
  fieldName: string;
  field: ElicitationField;
  required: boolean;
  draft: ElicitationFieldDraft;
  invalid: boolean;
  onChange: (change: Partial<ElicitationFieldDraft>) => void;
}) {
  const title = field.title || fieldName;
  const options = elicitationOptions(field);
  const selected = Array.isArray(draft.value) ? draft.value : [];
  const limits = elicitationFieldHint(field);
  const hint = [field.description, limits].filter(Boolean).join(' · ');
  const descriptionId = hint ? id + '-description' : undefined;
  return <div className="elicitation-field" data-included={draft.included} data-invalid={invalid || undefined}>
    <div className="elicitation-field-heading">
      <label id={id + '-label'} htmlFor={field.type === 'array' ? undefined : id}>{title}</label>
      {required ? <span className="elicitation-required">{tr('必填', 'Required')}</span>
        : <label className="elicitation-optional"><input type="checkbox" checked={draft.included} onChange={event => onChange({ included: event.target.checked })} />{tr('填写此项（可选）', 'Include (optional)')}</label>}
    </div>
    {hint && <p className="elicitation-field-hint" id={descriptionId}>{hint}</p>}
    {draft.included && (field.type === 'array' ? <div className="elicitation-checkboxes" role="group" aria-invalid={invalid || undefined} aria-labelledby={id + '-label'} aria-describedby={descriptionId}>
      {options.map(option => <label key={option.value} className="elicitation-check"><input type="checkbox" checked={selected.includes(option.value)} onChange={event => onChange({ value: event.target.checked ? [...selected, option.value] : selected.filter(value => value !== option.value) })} /><span>{option.label}</span></label>)}
    </div> : field.type === 'boolean' ? <Select className="input" id={id} aria-invalid={invalid || undefined} aria-describedby={descriptionId} value={typeof draft.value === 'boolean' ? String(draft.value) : ''} onChange={event => onChange({ value: event.target.value === '' ? undefined : event.target.value === 'true' })}>
      <option value="">{tr('请选择', 'Choose an answer')}</option><option value="true">{tr('是', 'Yes')}</option><option value="false">{tr('否', 'No')}</option>
    </Select> : options.length ? <Select className="input" id={id} aria-invalid={invalid || undefined} aria-describedby={descriptionId} value={draft.value === undefined ? '' : String(options.findIndex(option => option.value === draft.value))} onChange={event => onChange({ value: event.target.value === '' ? undefined : options[Number(event.target.value)].value })}>
      <option value="">{tr('请选择', 'Choose an answer')}</option>{options.map((option, index) => <option key={option.value} value={index}>{option.label}</option>)}
    </Select> : <input className="input" id={id} aria-invalid={invalid || undefined} aria-describedby={descriptionId} autoComplete="off"
      type={field.type === 'number' || field.type === 'integer' ? 'number' : field.type === 'string' && 'format' in field && field.format === 'email' ? 'email' : 'text'}
      step={field.type === 'integer' ? 1 : field.type === 'number' ? 'any' : undefined}
      value={typeof draft.value === 'string' ? draft.value : ''} onChange={event => onChange({ value: event.target.value })} />)}
  </div>;
}

function elicitationFieldHint(field: ElicitationField): string {
  const parts: string[] = [];
  if (field.type === 'number' || field.type === 'integer') {
    if (field.type === 'integer') parts.push(tr('整数', 'Whole number'));
    if (field.minimum !== undefined) parts.push(tr('最小 ', 'Minimum ') + field.minimum);
    if (field.maximum !== undefined) parts.push(tr('最大 ', 'Maximum ') + field.maximum);
  } else if (field.type === 'string') {
    if (field.minLength !== undefined) parts.push(tr('至少 ', 'At least ') + field.minLength + tr(' 个字符', ' characters'));
    if (field.maxLength !== undefined) parts.push(tr('最多 ', 'At most ') + field.maxLength + tr(' 个字符', ' characters'));
    if (field.format === 'email') parts.push(tr('电子邮箱', 'Email address'));
    if (field.format === 'uri') parts.push(tr('完整网址', 'Complete URL'));
    if (field.format === 'date') parts.push('YYYY-MM-DD');
    if (field.format === 'date-time') parts.push(tr('带时区的日期时间，例如 2026-11-10T10:00:00+08:00', 'Date and time with timezone, e.g. 2026-11-10T10:00:00+08:00'));
  } else if (field.type === 'array') {
    if (field.minItems !== undefined) parts.push(tr('至少选 ', 'Select at least ') + field.minItems + tr(' 项', ''));
    if (field.maxItems !== undefined) parts.push(tr('最多选 ', 'Select at most ') + field.maxItems + tr(' 项', ''));
  }
  return parts.join(' · ');
}
