import React, { useState, useEffect } from 'react';
import { useParams, useLocation } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import TaskSidebar from '../../components/TaskSidebar';
import ChatArea from '../../components/ChatArea';
import McpStepDetail from '../../components/detailPanel/McpStepDetail';
import InfraScanDetailPanel from '../../components/detailPanel/InfraScanDetailPanel';
import RedteamReportDetailPanel from '../../components/detailPanel/RedteamReportDetailPanel';
import JailbreakDetailPanel from '../../components/detailPanel/JailbreakDetailPanel';
import AgentScanDetailPanel from '../../components/detailPanel/AgentScanDetailPanel';
import WelcomeAnimation from '../../components/WelcomeAnimation';
import { TopBar } from '../../components/console/TopBar';
import {
  ExecutionStep,
  MCPScanResult,
  InfraScanResult,
  RedteamReportResult,
  JailbreakResult,
  AgentScanResult,
} from '../../types';
import { env } from '../../config/env';
import { useVersionCheck } from '../../hooks/useVersionCheck';

/**
 * 旧聊天工作台：保留原有 侧栏 + 对话 + 结果面板 三栏交互，只在外层加控制台顶栏。
 * 老链接 /#/ 与分享链接仍可访问；新任务入口走向导（/tasks/new）。
 */
const WorkspacePage: React.FC = () => {
  const { state, actions } = useApp();
  const location = useLocation();
  const { sessionId } = useParams();

  useVersionCheck();
  const [selectedStep, setSelectedStep] = useState<ExecutionStep | null>(null);
  const [selectedTool, setSelectedTool] = useState<{
    step: ExecutionStep;
    subStepIndex: number;
    toolIndex: number;
  } | null>(null);
  const [mcpResult, setMcpResult] = useState<MCPScanResult | undefined>(undefined);
  const [infraScanResult, setInfraScanResult] = useState<InfraScanResult | undefined>(undefined);
  const [redteamReportResult, setRedteamReportResult] = useState<RedteamReportResult | undefined>(undefined);
  const [jailbreakResult, setJailbreakResult] = useState<JailbreakResult | undefined>(undefined);
  const [agentScanResult, setAgentScanResult] = useState<AgentScanResult | undefined>(undefined);
  const [chatAreaWidth, setChatAreaWidth] = useState<number>(60);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [showWelcome, setShowWelcome] = useState<boolean>(env.VITE_ENABLE_WELCOME_ANIMATION);
  const [welcomeAnimationCompleted, setWelcomeAnimationCompleted] = useState<boolean>(
    !env.VITE_ENABLE_WELCOME_ANIMATION,
  );

  // 深链：/workspace/:sessionId 直接载入该任务
  useEffect(() => {
    if (sessionId && sessionId !== state.currentTaskId) {
      actions.loadTask(sessionId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  const handleStepSelect = (step: ExecutionStep | null) => {
    setSelectedStep(step);
    setSelectedTool(null);
    setMcpResult(undefined);
    setInfraScanResult(undefined);
    setRedteamReportResult(undefined);
    setJailbreakResult(undefined);
    setAgentScanResult(undefined);
  };

  const handleToolSelect = (step: ExecutionStep, subStepIndex: number, toolIndex: number) => {
    setSelectedTool({ step, subStepIndex, toolIndex });
    setSelectedStep(step);
    setMcpResult(undefined);
    setInfraScanResult(undefined);
    setRedteamReportResult(undefined);
    setJailbreakResult(undefined);
    setAgentScanResult(undefined);
  };

  const handleMcpResultSelect = (
    result: MCPScanResult | InfraScanResult | RedteamReportResult | JailbreakResult | AgentScanResult,
  ) => {
    const currentTask = state.tasks.find(task => task.id === state.currentTaskId);

    if (currentTask?.type === 'AI-Infra-Scan') {
      setInfraScanResult(result as InfraScanResult);
      setMcpResult(undefined);
      setRedteamReportResult(undefined);
      setJailbreakResult(undefined);
      setAgentScanResult(undefined);
    } else if (currentTask?.type === 'Model-Redteam-Report') {
      setRedteamReportResult(result as RedteamReportResult);
      setMcpResult(undefined);
      setInfraScanResult(undefined);
      setJailbreakResult(undefined);
      setAgentScanResult(undefined);
    } else if (currentTask?.type === 'Model-Jailbreak') {
      setJailbreakResult(result as JailbreakResult);
      setMcpResult(undefined);
      setInfraScanResult(undefined);
      setRedteamReportResult(undefined);
      setAgentScanResult(undefined);
    } else if (currentTask?.type === 'Agent-Scan') {
      setAgentScanResult(result as AgentScanResult);
      setMcpResult(undefined);
      setInfraScanResult(undefined);
      setRedteamReportResult(undefined);
      setJailbreakResult(undefined);
    } else {
      setMcpResult(result as MCPScanResult);
      setInfraScanResult(undefined);
      setRedteamReportResult(undefined);
      setJailbreakResult(undefined);
      setAgentScanResult(undefined);
    }
    setSelectedStep(null);
  };

  const toggleFullscreen = () => {
    setIsFullscreen(prev => !prev);
  };

  const handleWelcomeComplete = () => {
    setShowWelcome(false);
    setWelcomeAnimationCompleted(true);
  };

  // 欢迎动画只在工作台首次进入时播放
  useEffect(() => {
    if (location.pathname === '/workspace' || location.pathname === '/workspace/') {
      setShowWelcome(env.VITE_ENABLE_WELCOME_ANIMATION);
      if (!env.VITE_ENABLE_WELCOME_ANIMATION) {
        setWelcomeAnimationCompleted(true);
      }
    } else {
      setShowWelcome(false);
    }
  }, [location.pathname]);

  const currentTask = state.tasks.find(task => task.id === state.currentTaskId);
  const selectedStepIndex =
    selectedStep && currentTask ? currentTask.plan.findIndex(step => step.id === selectedStep.id) : undefined;

  useEffect(() => {
    setSelectedStep(null);
    setMcpResult(undefined);
    setInfraScanResult(undefined);
    setRedteamReportResult(undefined);
    setJailbreakResult(undefined);
    setAgentScanResult(undefined);
  }, [state.currentTaskId]);

  useEffect(() => {
    if (selectedStep && currentTask) {
      const updatedStep = currentTask.plan.find(step => step.id === selectedStep.id);
      if (updatedStep && updatedStep !== selectedStep) {
        setSelectedStep(updatedStep);
      }
    }

    if (selectedTool && currentTask) {
      const updatedStep = currentTask.plan.find(step => step.id === selectedTool.step.id);
      if (updatedStep && updatedStep !== selectedTool.step) {
        setSelectedTool({
          ...selectedTool,
          step: updatedStep,
        });
      }
    }
  }, [currentTask, selectedStep, selectedTool]);

  useEffect(() => {
    if (currentTask && (currentTask.status === 'completed' || currentTask.status === 'done')) {
      if (currentTask.type === 'Agent-Scan') {
        const agentResultMsg = currentTask.messages.find(msg => msg.type === 'result' && msg.agentScanResult);
        if (agentResultMsg?.agentScanResult) {
          setAgentScanResult(agentResultMsg.agentScanResult);
          setSelectedStep(null);
          return;
        }
      }

      const resultMessage = currentTask.messages.find(msg => msg.type === 'result');
      if (resultMessage) {
        if (resultMessage.mcpResult) {
          setMcpResult(resultMessage.mcpResult);
          setSelectedStep(null);
        } else if (resultMessage.infraScanResult) {
          setInfraScanResult(resultMessage.infraScanResult);
          setSelectedStep(null);
        } else if (resultMessage.redteamReportResult) {
          setRedteamReportResult(resultMessage.redteamReportResult);
          setSelectedStep(null);
        } else if (resultMessage.jailbreakResult) {
          setJailbreakResult(resultMessage.jailbreakResult);
          setSelectedStep(null);
        } else if (resultMessage.agentScanResult) {
          setAgentScanResult(resultMessage.agentScanResult);
          setSelectedStep(null);
        }
      }
    }
  }, [currentTask]);

  useEffect(() => {
    if (state.currentTaskId === null) {
      setChatAreaWidth(100);
    } else {
      setChatAreaWidth(50);
    }
  }, [state.currentTaskId]);

  const handleDragStart = () => {
    if (isFullscreen) return;
    setIsDragging(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const handleDragEnd = () => {
    setIsDragging(false);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  };

  const handleDragMove = (e: MouseEvent) => {
    if (!isDragging || isFullscreen) return;

    const container = document.getElementById('main-content');
    if (!container) return;

    const containerRect = container.getBoundingClientRect();
    const newWidth = ((e.clientX - containerRect.left) / containerRect.width) * 100;

    const clampedWidth = Math.max(20, Math.min(80, newWidth));
    setChatAreaWidth(clampedWidth);
  };

  useEffect(() => {
    if (isDragging) {
      document.addEventListener('mousemove', handleDragMove);
      document.addEventListener('mouseup', handleDragEnd);

      return () => {
        document.removeEventListener('mousemove', handleDragMove);
        document.removeEventListener('mouseup', handleDragEnd);
      };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDragging, isFullscreen]);

  const renderDetailPanel = () => {
    if (!currentTask) return null;

    switch (currentTask.type) {
      case 'AI-Infra-Scan':
        return (
          <InfraScanDetailPanel
            step={selectedStep}
            stepIndex={selectedStepIndex}
            infraScanResult={infraScanResult}
            selectedTool={selectedTool}
            isFullscreen={isFullscreen}
            onToggleFullscreen={toggleFullscreen}
          />
        );
      case 'Model-Redteam-Report':
        return (
          <RedteamReportDetailPanel
            step={selectedStep}
            stepIndex={selectedStepIndex}
            redteamReportResult={redteamReportResult}
            selectedTool={selectedTool}
            isFullscreen={isFullscreen}
            onToggleFullscreen={toggleFullscreen}
          />
        );
      case 'Model-Jailbreak':
        return (
          <JailbreakDetailPanel
            step={selectedStep}
            stepIndex={selectedStepIndex}
            jailbreakResult={jailbreakResult}
            selectedTool={selectedTool}
            isFullscreen={isFullscreen}
            onToggleFullscreen={toggleFullscreen}
          />
        );
      case 'Agent-Scan':
        return (
          <AgentScanDetailPanel
            step={selectedStep}
            agentScanResult={agentScanResult}
            selectedTool={selectedTool}
            isFullscreen={isFullscreen}
            onToggleFullscreen={toggleFullscreen}
          />
        );
      default:
        return (
          <McpStepDetail
            step={selectedStep}
            stepIndex={selectedStepIndex}
            mcpResult={mcpResult}
            selectedTool={selectedTool}
            isFullscreen={isFullscreen}
            onToggleFullscreen={toggleFullscreen}
            taskType={currentTask.type}
          />
        );
    }
  };

  return (
    <div className="c5" style={{ minHeight: 0 }}>
      {showWelcome && <WelcomeAnimation onComplete={handleWelcomeComplete} />}
      <TopBar />
      <div className="bg-gray-100 text-gray-900 flex overflow-hidden" style={{ height: 'calc(100vh - 58px)' }}>
        <div
          className={`transition-all duration-300 ease-in-out ${isFullscreen ? 'w-0 opacity-0 overflow-hidden' : 'w-80'}`}
          data-fullscreen={isFullscreen}
        >
          <TaskSidebar />
        </div>

        <div id="main-content" className="flex-1 flex relative" style={{ width: 'calc(100% - 320px)' }}>
          <div
            className={`transition-all duration-300 ease-in-out ${
              isFullscreen ? 'w-0 opacity-0 overflow-hidden' : 'flex-shrink-0'
            }`}
            style={!isFullscreen ? { width: `${chatAreaWidth}%` } : {}}
            data-fullscreen={isFullscreen}
          >
            <ChatArea
              selectedStep={selectedStep}
              onStepSelect={handleStepSelect}
              onMcpResultSelect={handleMcpResultSelect}
              onToolSelect={handleToolSelect}
              welcomeAnimationCompleted={welcomeAnimationCompleted}
            />
          </div>

          <div
            className={`transition-all duration-300 ease-in-out ${
              isFullscreen
                ? 'w-0 opacity-0 overflow-hidden'
                : 'w-1 bg-gray-50 hover:bg-gray-300 cursor-col-resize flex-shrink-0 relative group'
            }`}
            onMouseDown={handleDragStart}
          >
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="w-0.5 h-8 bg-gray-400 group-hover:bg-gray-500 transition-colors" />
            </div>
          </div>

          <div
            className="flex-shrink-0 transition-all duration-300 ease-in-out"
            style={{ width: isFullscreen ? '100%' : `${100 - chatAreaWidth}%`, zIndex: 1 }}
            data-fullscreen={isFullscreen}
          >
            {renderDetailPanel()}
          </div>
        </div>
      </div>
    </div>
  );
};

export default WorkspacePage;
