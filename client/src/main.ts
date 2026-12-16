import { createApp } from 'vue';
import { usePreferences } from '@auth-template/shared/vue';
import './style.css';
import App from './App.vue';
import router from './router';

// Read persisted theme/accent/zoom before the first paint so there is no flash.
usePreferences();

createApp(App).use(router).mount('#app');
