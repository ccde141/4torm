import { h } from 'vue'
import DefaultTheme from 'vitepress/theme'
import AsciiBreathingField from './AsciiBreathingField.vue'
import DocVideo from './DocVideo.vue'
import './custom.css'

export default {
  extends: DefaultTheme,
  Layout: () => h(DefaultTheme.Layout, null, {
    'layout-top': () => h(AsciiBreathingField),
  }),
  enhanceApp({ app }: { app: { component: (name: string, comp: unknown) => void } }) {
    app.component('DocVideo', DocVideo)
  },
}
