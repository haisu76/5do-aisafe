import React from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { AppProvider } from '../context/AppContext';
import { AuthGate } from '../config/privateModules';
import HelpDocumentPage from '../pages/HelpDocumentPage';
import ReportPage from '../pages/ReportPage';
import LLMProxyDetectPage from '../pages/LLMProxyDetectPage';
import DashboardPage from '../pages/console/DashboardPage';
import TaskListPage from '../pages/console/TaskListPage';
import NewTaskPage from '../pages/console/NewTaskPage';
import TaskDetailPage from '../pages/console/TaskDetailPage';
import ReportsPage from '../pages/console/ReportsPage';
import KnowledgeBasePage from '../pages/console/KnowledgeBasePage';
import WorkspacePage from '../pages/console/WorkspacePage';
import SettingsPage from '../pages/console/SettingsPage';
import OpLogPage from '../pages/console/OpLogPage';
import { Toaster } from './ui/sonner';
import { isDocSiteMode, extraRoutes } from '@/config/privateModules';
import '../styles/console.css';

/**
 * 控制台路由（新信息架构）
 *
 *   /                    总览
 *   /tasks               评估任务列表（表格化）
 *   /tasks/new           新建评估（五步向导）
 *   /tasks/:sessionId    任务详情
 *   /reports             报告中心
 *   /workspace           旧聊天工作台（保留老链接）
 *   /workspace/:sessionId 旧聊天工作台 + 深链到指定任务
 *   /oplogs              操作日志（仅管理员）
 */
const ConsoleRoutes: React.FC = () => (
  <Routes>
    <Route index element={<DashboardPage />} />
    <Route path="tasks" element={<TaskListPage />} />
    <Route path="tasks/new" element={<NewTaskPage />} />
    <Route path="tasks/:sessionId" element={<TaskDetailPage />} />
    <Route path="reports" element={<ReportsPage />} />
    <Route path="kb" element={<KnowledgeBasePage />} />
    <Route path="workspace" element={<WorkspacePage />} />
    <Route path="workspace/:sessionId" element={<WorkspacePage />} />
    <Route path="oplogs" element={<OpLogPage />} />
    <Route path="settings" element={<SettingsPage />} />
    <Route path="*" element={<Navigate to="/" replace />} />
  </Routes>
);

const App: React.FC = () => {
  // Doc-site mode (controlled by the private overlay): no login required; only shows the help doc page
  if (isDocSiteMode) {
    return (
      <Routes>
        <Route path="*" element={<HelpDocumentPage />} />
      </Routes>
    );
  }

  // Whether login is required is controlled by the private overlay (in the open-source build AuthGate is a passthrough and does not enable login)
  return (
    <Routes>
      <Route path="/report/:sessionId" element={<ReportPage />} />
      <Route path="/poison-detect" element={<LLMProxyDetectPage />} />
      <Route path="/help" element={<HelpDocumentPage />} />
      {extraRoutes.map(r => (
        <Route key={r.path} path={r.path} element={r.element} />
      ))}
      <Route
        path="/*"
        element={
          <AuthGate>
            <AppProvider>
              <ConsoleRoutes />
              <Toaster />
            </AppProvider>
          </AuthGate>
        }
      />
    </Routes>
  );
};

export default App;
