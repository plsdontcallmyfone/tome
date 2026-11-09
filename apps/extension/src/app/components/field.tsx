import { Input } from '@cadre/ui';

/** One labelled text input in the wallet's style (`Input.Root shrink`: values set from code keep the label clear). */
export function Field(props: {
  label: string;
  value: string;
  onChange(v: string): void;
  testId?: string;
  inputMode?: 'numeric' | 'decimal' | 'text';
  placeholder?: string;
  type?: 'text' | 'password';
}) {
  return (
    <Input.Root shrink>
      <Input.Label>{props.label}</Input.Label>
      <Input.Field
        type={props.type ?? 'text'}
        value={props.value}
        onChange={e => props.onChange((e.target as HTMLInputElement).value)}
        data-testid={props.testId}
        inputMode={props.inputMode}
        placeholder={props.placeholder}
        spellCheck={false}
        autoComplete={props.type === 'password' ? 'off' : undefined}
      />
    </Input.Root>
  );
}
