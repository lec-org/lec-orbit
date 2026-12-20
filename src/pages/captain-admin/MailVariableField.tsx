import type { JSX } from 'react';
import { MailVariableKind } from '../../shared/business-enums';
import { Select } from '@lec-space/ui/plain-select';
import { Switch } from '@lec-space/ui/plain-switch';
import { Input, Textarea } from '@lec-space/ui/input';
import type { MailTemplateVariableDef } from '@shared/mailTemplates';
import styles from './CaptainAdmin.module.css';

export function MailVariableField({ def, value, recipientMode, updateVarValue }: {
  def: MailTemplateVariableDef;
  value: string | boolean | undefined;
  recipientMode: 'single' | 'batch';
  updateVarValue: (key: string, value: string | boolean) => void;
}): JSX.Element {
    if (def.kind === MailVariableKind.Boolean) {
      const checked =
        typeof value === 'boolean'
          ? (value as boolean)
          : def.sample !== 'false';
      return (
        <div key={def.key} className={styles.switchRow}>
          <div>
            <div className={styles.fieldLabel}>{def.label}</div>
            {def.placeholder && <span className={styles.fieldHint}>{def.placeholder}</span>}
          </div>
          <Switch aria-label={def.label} checked={checked} onCheckedChange={(v) => updateVarValue(def.key, v)} />
        </div>
      );
    }

    const val = typeof value === 'string' ? (value as string) : '';
    const resolveBatchHint = () => {
      if (recipientMode === 'batch' && def.batchColumn) {
        if (def.batchColumn === 'extra1') {
          return '（名单第 3 列可覆盖）';
        }
        return '（名单第 4 列可覆盖）';
      }
      return '';
    };
    const batchHint = resolveBatchHint();

    if (def.kind === 'select') {
      const options = def.options ?? [];
      return (
        <label key={def.key} className={styles.field}>
          <span className={styles.fieldLabel}>
            {def.label}
            {batchHint}
            {def.required && <span className={styles.requiredMark}>*</span>}
          </span>
          <Select fullWidth aria-label={def.label} value={val}
            onValueChange={value => updateVarValue(def.key, value ?? '')}
            options={[
              { value: '', label: def.placeholder || '请选择' + def.label },
              ...options.map(option => ({ value: option, label: option })),
              ...(val && !options.includes(val) ? [{ value: val, label: val }] : []),
            ]} />
        </label>
      );
    }

    if (def.kind === 'textarea') {
      return (
        <label key={def.key} className={styles.field}>
          <span className={styles.fieldLabel}>
            {def.label}
            {batchHint}
            {def.required && <span className={styles.requiredMark}>*</span>}
          </span>
          <Textarea
            rows={3}
            placeholder={def.placeholder || def.sample || `填写${def.label}`}
            value={val}
            onValueChange={(v) => updateVarValue(def.key, v)}
          />
        </label>
      );
    }

    return (
      <label key={def.key} className={styles.field}>
        <span className={styles.fieldLabel}>
          {def.label}
          {batchHint}
          {def.required && <span className={styles.requiredMark}>*</span>}
        </span>
        <Input
          placeholder={def.placeholder || def.sample || `填写${def.label}`}
          value={val}
          onValueChange={(v) => updateVarValue(def.key, v)}
        />
      </label>
    );
}
