import { usePanelDissolve } from '../../../components/layout/usePanelDissolve';
import './cyclone-panel-motion.css';

const options = {
  name: 'cyclone-panel',
  captions: 'h2, h3, [data-workspace-caption], .cyclone-conversation-header__title, .cyclone-org-inspector > strong',
  navigation: '[data-cyclone-nav], .cyclone-org-workspace__tabs button, .cyclone-workspace-tabs button, '
    + '.cy-seat-nav__button, .cy-seat-detail__close, .cy-overview__reader .secondary-panel__close',
};

export function useCyclonePanelSwitch<T extends HTMLElement>() {
  return usePanelDissolve<T>(options);
}
