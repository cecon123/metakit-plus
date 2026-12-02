import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { VaultApp } from './VaultApp.jsx';

createRoot(document.getElementById('root')).render(<VaultApp />);
