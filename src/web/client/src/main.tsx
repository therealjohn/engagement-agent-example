import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Link, RouterProvider } from 'react-router';
import { Layout } from './layout';
import { AgentHome, ThreadPage } from './pages/agent';
import { CustomerPage } from './pages/customer';
import { Customers } from './pages/customers';
import { FollowUps, Labels, Reviews, Stakeholders } from './pages/lists';
import { Overview } from './pages/overview';
import './styles.css';

function NotFound() {
  return (
    <div className="page">
      <h1>Page not found</h1>
      <p><Link to="/">Go to the overview</Link></p>
    </div>
  );
}

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { index: true, element: <Overview /> },
      { path: 'agent', element: <AgentHome /> },
      { path: 'agent/:id', element: <ThreadPage /> },
      { path: 'customers', element: <Customers /> },
      { path: 'customers/:id', element: <CustomerPage /> },
      { path: 'followups', element: <FollowUps /> },
      { path: 'stakeholders', element: <Stakeholders /> },
      { path: 'reviews', element: <Reviews /> },
      { path: 'labels', element: <Labels /> },
      { path: '*', element: <NotFound /> },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
