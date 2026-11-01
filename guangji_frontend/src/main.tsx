import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import './index.css'
import './styles/library.css'
import App from './App.tsx'
import RootLayout from './layouts/RootLayout.tsx'
import { queryClient } from './lib/queryClient'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RootLayout>
        <App />
      </RootLayout>
    </QueryClientProvider>
  </StrictMode>
)
