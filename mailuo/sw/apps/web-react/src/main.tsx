import React from 'react';
import {createRoot} from 'react-dom/client';
import {App} from './App';
import {WorkspaceStart} from './WorkspaceStart';
import {showWorkspaceStart} from './workspace';
import './style.css';
createRoot(document.getElementById('root')!).render(<React.StrictMode>{showWorkspaceStart()?<WorkspaceStart/>:<App/>}</React.StrictMode>);
