import { render } from 'preact';
import './tokens.css';
import './global.css';
import { App } from './App';

const root = document.getElementById('app');
if (root) {
  render(<App />, root);
}
