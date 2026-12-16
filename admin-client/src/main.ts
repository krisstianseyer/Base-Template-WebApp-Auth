import { createApp } from 'vue';
import { usePreferences } from '@auth-template/shared/vue';
import './style.css';
import App from './App.vue';
import router from './router';
import { refreshSession } from './stores/session';

usePreferences('auth-template.admin.prefs', { accent: '#ffb020' });

void (async () => {
  await refreshSession();
  createApp(App).use(router).mount('#app');
})();
