import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import AppLayout from "@/components/AppLayout";
import ScrollToTop from "@/components/ScrollToTop";
import { ErrorBoundary, PageErrorBoundary } from "@/components/ErrorBoundary";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import DailyCashPage from "@/pages/DailyCashPage";
import DailyCashHistoryPage from "@/pages/DailyCashHistoryPage";
import ClientsPage from "@/pages/ClientsPage";
import ClientDetailPage from "@/pages/ClientDetailPage";
import ClientFinancialProfilePage from "@/pages/ClientFinancialProfilePage";
import NewLoanPage from "@/pages/NewLoanPage";
import LoanDetailPage from "@/pages/LoanDetailPage";
import PaymentHistoryPage from "@/pages/PaymentHistoryPage";
import ActiveLoansPage from "@/pages/ActiveLoansPage";
import ReportsPage from "@/pages/ReportsPage";
import OverdueLoansPage from "@/pages/OverdueLoansPage";
import AuthPage from "@/pages/AuthPage";
import NotFound from "./pages/NotFound";
import UnpaidInstallmentsPage from "@/pages/UnpaidInstallmentsPage";
import LoanOverdueDetailPage from "@/pages/LoanOverdueDetailPage";
import NewLoanSelectClientPage from "@/pages/NewLoanSelectClientPage";
import CaixaPage from "@/pages/CaixaPage";
import CashHistoryPage from "@/pages/CashHistoryPage";
import AdminPage from "@/pages/AdminPage";

import AdminPanelPage from "@/pages/AdminPanelPage";
import AdminWorkerDetailPage from "@/pages/AdminWorkerDetailPage";
import SuperAdminPage from "@/pages/SuperAdminPage";
import SuperAdminDetailPage from "@/pages/SuperAdminDetailPage";
import SuperAdminWorkerDetailPage from "@/pages/SuperAdminWorkerDetailPage";
import AuditPage from "@/pages/AuditPage";
import AccountPage from "@/pages/AccountPage";
import DailyReportPage from "@/pages/DailyReportPage";
import { WorkerFilterProvider } from "@/hooks/useWorkerFilter";
import { useEffectiveScope } from "@/hooks/useEffectiveScope";
import { ConfirmProvider } from "@/hooks/useConfirm";
import { CashGuardProvider } from "@/components/CashGuardProvider";

import { Loader2 } from "lucide-react";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    },
  },
});

function WrappedRoute({ element }: { element: React.ReactNode }) {
  const location = useLocation();
  // Persisting the client search must not recreate its input or open dialogs.
  // Keep the existing reset behavior for every other route/query parameter.
  const params = new URLSearchParams(location.search);
  if (location.pathname === "/clients") params.delete("q");
  // Consuming a loan action must not destroy the dialog it just opened.
  if (/^\/loans\/[^/]+$/.test(location.pathname)) params.delete("action");
  // Profile filters and selected tab derive in memory; keep the mounted page.
  if (/^\/clients\/[^/]+\/financial-profile$/.test(location.pathname)) {
    ["ciclo", "periodo", "de", "ate", "aba"].forEach(p => params.delete(p));
  }
  const k = location.pathname + params.toString();
  return <PageErrorBoundary key={k}>{element}</PageErrorBoundary>;
}

/**
 * Trabalhador-only: admin/super_admin é redirecionado para seu dashboard,
 * EXCETO quando estiver visualizando um trabalhador específico (escopo efetivo).
 */
function WorkerOnlyRoute({ children }: { children: React.ReactNode }) {
  const { isAdmin, isSuperAdmin, loading } = useAuth();
  const { viewingAsWorker } = useEffectiveScope();
  if (loading) {
    return (<div className="flex min-h-screen items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>);
  }
  if (viewingAsWorker) return <>{children}</>;
  if (isSuperAdmin) return <Navigate to="/super-admin" replace />;
  if (isAdmin) return <Navigate to="/admin" replace />;
  return <>{children}</>;
}

/**
 * Página oficial de "Relatórios".
 * Trabalhador: relatório diário completo (DailyReportPage).
 * Admin/SuperAdmin: relatórios consolidados (ReportsPage) — inalterado.
 */
function ReportsRoute() {
  const { isAdmin, isSuperAdmin, loading } = useAuth();
  if (loading) {
    return (<div className="flex min-h-screen items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>);
  }
  if (isAdmin || isSuperAdmin) return <ReportsPage />;
  return <DailyReportPage />;
}

/**
 * Rota antiga "/daily-report": todos os perfis são redirecionados
 * para a área oficial "/reports".
 */
function LegacyDailyReportRoute() {
  const location = useLocation();
  return <Navigate to={`/reports${location.search}`} replace />;
}





function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { session, loading, accessChecking } = useAuth();
  const location = useLocation();
  if (loading || (session && accessChecking)) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }
  if (!session) {
    return <Navigate to="/auth" replace state={{ from: location }} />;
  }
  return <>{children}</>;
}

function AdminRoute({ children }: { children: React.ReactNode }) {
  const { isAdmin, isSuperAdmin, loading } = useAuth();
  if (loading) {
    return (<div className="flex min-h-screen items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>);
  }
  if (!isAdmin && !isSuperAdmin) return <Navigate to="/" replace />;
  return <>{children}</>;
}

function SuperAdminRoute({ children }: { children: React.ReactNode }) {
  const { isAdmin, isSuperAdmin, loading } = useAuth();
  if (loading) {
    return (<div className="flex min-h-screen items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>);
  }
  if (!isSuperAdmin) return <Navigate to={isAdmin ? "/admin" : "/"} replace />;
  return <>{children}</>;
}


function AppRoutes() {
  return (
    <Routes>
      <Route path="/auth" element={<AuthPage />} />
      <Route
        path="/*"
        element={
          <ProtectedRoute>
            <AppLayout>
              <Routes>
                <Route path="/" element={<WorkerOnlyRoute><WrappedRoute element={<DailyCashPage />} /></WorkerOnlyRoute>} />
                <Route path="/daily-cash-history" element={<WrappedRoute element={<DailyCashHistoryPage />} />} />
                <Route path="/clients" element={<WrappedRoute element={<ClientsPage />} />} />
                <Route path="/clients/:clientId" element={<WrappedRoute element={<ClientDetailPage />} />} />
                <Route path="/clients/:clientId/financial-profile" element={<WrappedRoute element={<ClientFinancialProfilePage />} />} />
                <Route path="/clients/:clientId/new-loan" element={<WrappedRoute element={<NewLoanPage />} />} />
                <Route path="/loans/:loanId" element={<WrappedRoute element={<LoanDetailPage />} />} />
                <Route path="/loans/:loanId/unpaid" element={<WrappedRoute element={<UnpaidInstallmentsPage />} />} />
                <Route path="/loans/:loanId/overdue" element={<WrappedRoute element={<LoanOverdueDetailPage />} />} />
                <Route path="/new-loan" element={<WrappedRoute element={<NewLoanSelectClientPage />} />} />
                <Route path="/active-loans" element={<WrappedRoute element={<ActiveLoansPage />} />} />
                <Route path="/overdue" element={<WrappedRoute element={<OverdueLoansPage />} />} />
                <Route path="/today-summary" element={<Navigate to="/reports" replace />} />
                <Route path="/payment-history" element={<WrappedRoute element={<PaymentHistoryPage />} />} />
                <Route path="/caixa" element={<WrappedRoute element={<CaixaPage />} />} />
                <Route path="/cash-history" element={<WrappedRoute element={<CashHistoryPage />} />} />
                <Route path="/reports" element={<WrappedRoute element={<ReportsRoute />} />} />

                <Route path="/admin-tools" element={<AdminRoute><WrappedRoute element={<AdminPage />} /></AdminRoute>} />
                <Route path="/audit" element={<AdminRoute><WrappedRoute element={<AuditPage />} /></AdminRoute>} />
                <Route path="/account" element={<WrappedRoute element={<AccountPage />} />} />
                <Route path="/daily-report" element={<WrappedRoute element={<LegacyDailyReportRoute />} />} />
                <Route path="/team-report" element={<Navigate to="/reports" replace />} />
                <Route path="/auditoria" element={<Navigate to="/audit" replace />} />
                <Route path="/audit-logs" element={<Navigate to="/audit" replace />} />
                
                <Route path="/admin" element={<AdminRoute><WrappedRoute element={<AdminPanelPage />} /></AdminRoute>} />
                <Route path="/admin/worker/:id" element={<AdminRoute><WrappedRoute element={<AdminWorkerDetailPage />} /></AdminRoute>} />
                <Route path="/super-admin" element={<SuperAdminRoute><WrappedRoute element={<SuperAdminPage />} /></SuperAdminRoute>} />
                <Route path="/super-admin/worker/:id" element={<SuperAdminRoute><WrappedRoute element={<SuperAdminWorkerDetailPage />} /></SuperAdminRoute>} />
                <Route path="/super-admin/:adminId" element={<SuperAdminRoute><WrappedRoute element={<SuperAdminDetailPage />} /></SuperAdminRoute>} />
                <Route path="*" element={<NotFound />} />
              </Routes>
            </AppLayout>
          </ProtectedRoute>
        }
      />
    </Routes>
  );
}

const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <BrowserRouter>
        <ScrollToTop />
        <ErrorBoundary>
          <AuthProvider>
            <WorkerFilterProvider>
              <ConfirmProvider>
                <CashGuardProvider>
                  <AppRoutes />
                </CashGuardProvider>
              </ConfirmProvider>

            </WorkerFilterProvider>
          </AuthProvider>
        </ErrorBoundary>
      </BrowserRouter>
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;
