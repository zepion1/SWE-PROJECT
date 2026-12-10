import type { ComponentType } from "react";
import { Navigate, Route, Routes, useParams } from "react-router";
import { AuthProvider } from "./auth/AuthContext";
import { Placeholder } from "./components/Placeholder";
import { PublicLayout } from "./layouts/PublicLayout";
import { StaffLayout } from "./layouts/StaffLayout";
import { CustomerAccountPage } from "./pages/public/CustomerAccountPage";
import { ReportsPage } from "./pages/staff/ReportsPage";
import { NearbyPage } from "./pages/public/NearbyPage";
import { SearchPage } from "./pages/public/SearchPage";
import { AdminPage, AuditLogPage, NewStaffAccountPage, StaffAccountPage } from "./pages/staff/AdminPage";
import { DeliveriesPage, InspectDeliveryPage, ReviewDeliveryPage } from "./pages/staff/DeliveriesPage";
import { AdjustmentDetailPage, AdjustmentsPage, RecordCountPage } from "./pages/staff/AdjustmentsPage";
import { InventoryMovementDetailPage, InventoryMovementsPage, SaleDetailPage, SalesHistoryPage } from "./pages/staff/StockDocumentsPage";
import { CheckoutPage } from "./pages/staff/CheckoutPage";
import { ExpirationPage, StockRemovalPage } from "./pages/staff/ExpirationPage";
import { PosConflictsPage } from "./pages/staff/PosConflictsPage";
import { InventoryPage } from "./pages/staff/InventoryPage";
import { DashboardPage, ForecastsPage } from "./pages/staff/DashboardPage";
import { LoginPage } from "./pages/staff/LoginPage";
import { NewOrderPage, OrderDetailPage, OrdersPage } from "./pages/staff/OrdersPage";
import { NewProductPage, ProductDetailPage } from "./pages/staff/ProductsPage";
import { NewSupplierPage, SupplierDetailPage, SuppliersPage } from "./pages/staff/SuppliersPage";
import { staffScreens } from "./routes";

/** Screens that are built. Every other screen in routes.ts renders its <Placeholder>. */
const BUILT_STAFF_PAGES: Record<string, ComponentType> = {
  "/staff": DashboardPage,
  "/staff/forecasts": ForecastsPage,
  "/staff/inventory": InventoryPage,
  "/staff/receive": DeliveriesPage,
  "/staff/adjustments": AdjustmentsPage,
  "/staff/checkout": CheckoutPage,
  "/staff/sales": SalesHistoryPage,
  "/staff/inventory-movements": InventoryMovementsPage,
  "/staff/expiring": ExpirationPage,
  "/staff/pos-conflicts": PosConflictsPage,
  "/staff/orders": OrdersPage,
  "/staff/suppliers": SuppliersPage,
  "/staff/admin": AdminPage,
  "/staff/reports": ReportsPage,
};

/**
 * Two route trees in one bundle (ARCHITECTURE.md §2):
 *   /         customer portal (public)
 *   /staff/*  pharmacy operations (staff session required)
 */
export function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route element={<PublicLayout />}>
          <Route index element={<SearchPage />} />
          <Route path="/nearby" element={<NearbyPage />} />
          <Route path="/account" element={<CustomerAccountPage />} />
        </Route>

        <Route path="/staff/login" element={<LoginPage />} />
        <Route element={<StaffLayout />}>
          <Route path="/staff/forecasts/demand" element={<ForecastsPage key="demand" screen="forecast" />} />
          <Route path="/staff/forecasts/thresholds" element={<ForecastsPage key="thresholds" screen="settings" />} />
          <Route path="/staff/forecasts/recommendations/:recommendationId" element={<ForecastsPage key="review" screen="review" />} />
          <Route path="/staff/sales/:saleId" element={<SaleDetailPage />} />
          <Route path="/staff/inventory-movements/:kind/:movementId" element={<InventoryMovementDetailPage />} />
          <Route path="/staff/adjustments/new" element={<RecordCountPage />} />
          <Route path="/staff/adjustments/:adjustmentId" element={<AdjustmentDetailPage />} />
          <Route path="/staff/expiring/remove/:lotId" element={<StockRemovalPage />} />
          <Route path="/staff/orders/new" element={<NewOrderPage />} />
          <Route path="/staff/orders/:orderId" element={<OrderDetailPage />} />
          <Route path="/staff/inventory/products/new" element={<NewProductPage />} />
          <Route path="/staff/inventory/products/:productId" element={<ProductDetailPage />} />
          <Route path="/staff/products" element={<Navigate to="/staff/inventory" replace />} />
          <Route path="/staff/products/:productId" element={<LegacyProductRoute />} />
          <Route path="/staff/suppliers/new" element={<NewSupplierPage />} />
          <Route path="/staff/suppliers/:supplierId" element={<SupplierDetailPage />} />
          <Route path="/staff/admin/new" element={<NewStaffAccountPage />} />
          <Route path="/staff/admin/audit" element={<AuditLogPage />} />
          <Route path="/staff/admin/:userId" element={<StaffAccountPage />} />
          <Route path="/staff/receive/inspect/:orderId" element={<InspectDeliveryPage />} />
          <Route path="/staff/receive/review/:checkId" element={<ReviewDeliveryPage />} />
          {staffScreens.map((s) => {
            const Page = BUILT_STAFF_PAGES[s.path];
            return <Route key={s.path} path={s.path} element={Page ? <Page /> : <Placeholder spec={s} />} />;
          })}
        </Route>

        <Route element={<PublicLayout />}>
          <Route path="*" element={<p>Page not found.</p>} />
        </Route>
      </Routes>
    </AuthProvider>
  );
}

function LegacyProductRoute() {
  const { productId } = useParams();
  return <Navigate to={`/staff/inventory/products/${encodeURIComponent(productId ?? "")}`} replace />;
}
