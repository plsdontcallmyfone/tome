import { Box, BoxProps } from 'kit-styles/jsx';

export function Divider(props: BoxProps) {
  return <Box bg="ink.border-default" height="1px" width="100%" {...props} />;
}
