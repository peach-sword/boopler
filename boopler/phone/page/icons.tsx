import { Icon } from "#remixcn/lib/icons.tsx";

/** On RemixCN's grid of 24 by 24, as the ones of the software's page. */
export const CloseIcon = () => () => (
  <Icon>
    <path d="M6 6l12 12M18 6L6 18" />
  </Icon>
);

export const RefreshIcon = () => () => (
  <Icon>
    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
    <path d="M21 3v6h-6" />
  </Icon>
);
