import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AdminPortal } from './pages/AdminPortal';
import { AuthPage } from './pages/AuthPage';
import { ContactTrackPage } from './pages/ContactTrackPage';
import { UserPortal } from './pages/UserPortal';
import { VolunteerPortal } from './pages/VolunteerPortal';
import { WelcomeFlow } from './pages/WelcomeFlow';
import type { Role } from './lib/types';

function ProtectedRoute({ roles, children }: { roles: Role[]; children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen bg-canvas flex items-center justify-center text-slate-400 text-sm">
        Initializing SafeCircle AI...
      </div>
    );
  }
  if (!user) return <Navigate to="/auth" replace />;
  if (!roles.includes(user.role)) {
    const dest = user.role === 'ADMIN' ? '/admin' : user.role === 'VOLUNTEER' ? '/volunteer' : '/app';
    return <Navigate to={dest} replace />;
  }
  return <>{children}</>;
}

function HomeRedirect() {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (!user) return <WelcomeFlow />;
  const dest = user.role === 'ADMIN' ? '/admin' : user.role === 'VOLUNTEER' ? '/volunteer' : '/app';
  return <Navigate to={dest} replace />;
}

export function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<HomeRedirect />} />
          <Route path="/welcome" element={<WelcomeFlow />} />
          <Route path="/auth" element={<AuthPage />} />
          <Route path="/track/:shareToken" element={<ContactTrackPage />} />
          <Route
            path="/app"
            element={
              <ProtectedRoute roles={['USER', 'ADMIN']}>
                <UserPortal />
              </ProtectedRoute>
            }
          />
          <Route
            path="/volunteer"
            element={
              <ProtectedRoute roles={['VOLUNTEER', 'ADMIN']}>
                <VolunteerPortal />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin"
            element={
              <ProtectedRoute roles={['ADMIN']}>
                <AdminPortal />
              </ProtectedRoute>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}

export default App;
