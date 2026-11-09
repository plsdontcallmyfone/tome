import { Approver } from '@cadre/ui';

interface TransactionHeaderProps {
  title: string;
  onPressRequestedByLink(e: React.MouseEvent<HTMLAnchorElement>): void;
}
export function TransactionHeader({ title, onPressRequestedByLink }: TransactionHeaderProps) {
  return <Approver.Header title={title} onPressRequestedByLink={onPressRequestedByLink} />;
}
