import React, { useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { 
  Settings, 
  Blocks, 
  Globe,
  ScrollText,
  X,
  Bot,
  RefreshCw
} from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { toast } from 'sonner';
import { runDataSync } from '../lib/updateData';
// 模型管理已收敛到主菜单「设置 → 模型配置」，工作台设置不再保留重复入口。
import KnowledgeBaseSettings, { KnowledgeBaseSettingsRef } from './management/KnowledgeBaseDialog';
import AgentManagementDialog from './management/AgentManagementDialog';
import LanguageSwitcher from './LanguageSwitcher';
import Changelog from './Changelog';
// The open-source build always shows the "Update data" button (used to sync the latest community fingerprint/vulnerability databases)
const showUpdateDataButton = true;

interface SettingsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: 'plugins' | 'agents' | 'language' | 'changelog';
}

const SettingsDialog = ({ isOpen, onClose, initialTab = 'plugins' }: SettingsDialogProps) => {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState(initialTab);
  const [changelogVersion, setChangelogVersion] = useState<string>('');
  const [updating, setUpdating] = useState(false);
  const knowledgeBaseRef = useRef<KnowledgeBaseSettingsRef>(null);

  // Update data: shared with Settings → Plugins & knowledge base (same API, same polling logic)
  const handleUpdateData = async () => {
    if (updating) return;
    setUpdating(true);
    try {
      const { filesUpdated } = await runDataSync();
      toast.success(t('knowledgeBase.updateDataSuccess'), {
        description:
          filesUpdated === 0
            ? t('knowledgeBase.dataAlreadyUpToDate')
            : t('knowledgeBase.filesUpdatedCount', { count: filesUpdated }),
      });
      // Re-fetch jailbreak eval sets, AI-app fingerprints, and the vulnerability database
      knowledgeBaseRef.current?.refreshAll();
    } catch (e: any) {
      toast.error(t('knowledgeBase.updateDataFailed'), {
        description: e?.detail?.summary || e?.message || t('knowledgeBase.updateDataFailed'),
      });
    } finally {
      setUpdating(false);
    }
  };

  React.useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  React.useEffect(() => {
    if (activeTab !== 'changelog') {
        setChangelogVersion('');
    }
  }, [activeTab]);

  const handleVersionLoaded = React.useCallback((version: string) => {
    setChangelogVersion(version);
  }, []);

  const menuItems = [
    { id: 'agents', icon: Bot, label: t('task.agentConfig') },
    { id: 'plugins', icon: Blocks, label: t('task.pluginManagement') },
    { id: 'language', icon: Globe, label: t('language.switch') || 'Language' },
    { id: 'changelog', icon: ScrollText, label: t('common.changelog') || 'Changelog' },
  ];

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
        <DialogContent className="max-w-[1000px] w-[90vw] h-[80vh] p-0 flex overflow-hidden gap-0">
            {/* Sidebar */}
            <div className="w-64 bg-gray-50 border-r border-gray-200 flex flex-col">
                <div className="p-4 border-b border-gray-200 flex items-center gap-2">
                    <Settings className="w-5 h-5 text-gray-500" />
                    <DialogTitle className="font-semibold text-gray-700 text-base">{t('common.settings') || 'Settings'}</DialogTitle>
                </div>
                <div className="p-2 flex-1 overflow-y-auto">
                    {menuItems.map(item => (
                        <button
                            key={item.id}
                            onClick={() => setActiveTab(item.id as any)}
                            className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors mb-1 ${
                                activeTab === item.id 
                                    ? 'bg-white text-blue-600 shadow-sm font-medium' 
                                    : 'text-gray-600 hover:bg-gray-200/50'
                            }`}
                        >
                            <item.icon className="w-4 h-4" />
                            {item.label}
                        </button>
                    ))}
                </div>
            </div>

            {/* Content */}
            <div className="flex-1 flex flex-col min-w-0 bg-white">
                 <div className="flex justify-between items-center p-4 border-b border-gray-200 h-[57px]">
                    <h2 className="text-lg font-medium flex items-center gap-3">
                        {menuItems.find(i => i.id === activeTab)?.label}
                        {activeTab === 'changelog' && changelogVersion && (
                            <span className="text-sm font-normal text-gray-500 bg-blue-100 px-2 py-1 rounded-full">
                                {changelogVersion}
                            </span>
                        )}
                        {activeTab === 'plugins' && showUpdateDataButton && (
                            <button
                                type="button"
                                onClick={handleUpdateData}
                                disabled={updating}
                                className="flex items-center gap-1 ml-2 text-sm font-normal text-blue-600 hover:text-blue-700 disabled:text-blue-400 disabled:cursor-not-allowed transition-colors"
                            >
                                <RefreshCw className={`w-4 h-4 ${updating ? 'animate-spin' : ''}`} />
                                {updating ? t('knowledgeBase.updatingData') : t('knowledgeBase.updateData')}
                            </button>
                        )}
                    </h2>
                </div>
                <div className="flex-1 overflow-hidden relative flex flex-col">
                    {activeTab === 'plugins' && <KnowledgeBaseSettings ref={knowledgeBaseRef} />}
                    {activeTab === 'agents' && <AgentManagementDialog />}
                    {activeTab === 'language' && (
                        <div className="p-6 flex flex-col items-center justify-center h-full">
                            <h3 className="text-lg font-medium text-gray-700 mb-6">{t('language.select')}</h3>
                             <div className="scale-150">
                                <LanguageSwitcher />
                             </div>
                        </div>
                    )}
                    {activeTab === 'changelog' && (
                        <Changelog 
                            onVersionLoaded={handleVersionLoaded}
                        />
                    )}
                </div>
            </div>
        </DialogContent>
    </Dialog>
  );
};

export default SettingsDialog;
