import { render } from 'preact';
import './styles.css';
import { App } from './App.jsx';
import { ErrorBoundary } from './ErrorBoundary.jsx';

render(
  <ErrorBoundary label="Kronos IDX gagal ditampilkan. Muat ulang halaman untuk mencoba lagi.">
    <App />
  </ErrorBoundary>,
  document.getElementById('app')
);
