import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { LanguageProvider } from './i18n/LanguageContext.jsx'
import { JobProvider } from './context/JobContext.jsx'
import { WorkspaceFilesProvider } from './context/WorkspaceFilesContext.jsx'
import ErrorBoundary from './components/ErrorBoundary.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary>
      <LanguageProvider>
        <WorkspaceFilesProvider>
          <JobProvider>
            <App />
          </JobProvider>
        </WorkspaceFilesProvider>
      </LanguageProvider>
    </ErrorBoundary>
  </StrictMode>,
)
