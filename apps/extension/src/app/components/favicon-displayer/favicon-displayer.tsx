import { Favicon } from '@kit/ui';
import { Box } from 'kit-styles/jsx';

interface FaviconDisplayerProps {
  requester: string;
}

export function FaviconDisplayer({ requester }: FaviconDisplayerProps) {
  return (
    <Box
      bg="ink.background-primary"
      p="space.04"
      borderRadius="lg"
      display="inline-block"
      borderColor="ink.border-default"
      borderWidth="1px"
      width="72px"
      height="72px"
    >
      <Favicon origin={requester} size={32} />
    </Box>
  );
}
