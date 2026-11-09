import { HStack, styled } from 'cadre-styles/jsx';

import { Button, CheckmarkIcon, SkeletonLoader } from '@cadre/ui';

interface GetTransactionActionsArgs {
  isLoading: boolean;
  isError: boolean;
  isBroadcasting: boolean;
  isSubmitted: boolean;
  onCancel(): void;
  onApprove(): Promise<void> | void;
}
export function getTransactionActions({
  isError,
  isLoading,
  isBroadcasting,
  isSubmitted,
  onCancel,
  onApprove,
}: GetTransactionActionsArgs) {
  if (isLoading) {
    return [
      <SkeletonLoader key="skeleton" isLoading height="40px" />,
      <SkeletonLoader key="skeleton" isLoading height="40px" />,
    ];
  }

  if (isError) return [];

  if (isBroadcasting) {
    return [
      <Button key="submitting" fullWidth aria-busy disabled>
        Submitting...
      </Button>,
    ];
  }

  if (isSubmitted) {
    return [
      <Button key="submitting" bg="green.action-primary-default" fullWidth disabled>
        <HStack justifyContent="center" alignItems="center" gap="space.02">
          <CheckmarkIcon color="ink.text-primary" variant="small" />
          <styled.span textStyle="label.02">Submitted</styled.span>
        </HStack>
      </Button>,
    ];
  }

  return [
    <Button key="cancel" onClick={onCancel} fullWidth variant="outline" data-testid="reject">
      <styled.span textStyle="label.02">Cancel</styled.span>
    </Button>,
    <Button type="submit" key="approve" onClick={onApprove} fullWidth data-testid="approve">
      <styled.span textStyle="label.02">Approve</styled.span>
    </Button>,
  ];
}
