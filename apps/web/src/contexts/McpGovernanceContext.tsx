import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  fetchMcpStatus,
  openMcpOAuthPopup,
  resolveMcpApproval,
  startMcpOAuth,
} from '../lib/mcpApi';
import { saveMcpConnector } from '../lib/store';
import type {
  McpApprovalAction,
  McpApprovalRequestEvent,
  McpStepUpEvent,
} from '@dispatch/contracts';
import { useToast } from './ToastContext';
import { useWorkspaceData } from './WorkspaceDataContext';

interface McpGovernanceContextValue {
  pendingMcpApprovals: McpApprovalRequestEvent[];
  pendingMcpStepUps: McpStepUpEvent[];
  chiefPendingApprovals: McpApprovalRequestEvent[];
  chiefPendingStepUps: McpStepUpEvent[];
  pendingApprovalTaskIds: Set<string>;
  enqueueApproval: (approval: McpApprovalRequestEvent) => void;
  clearApprovalsForTask: (taskId: string) => void;
  clearChiefApprovals: () => void;
  enqueueStepUp: (stepUp: McpStepUpEvent) => void;
  respondApproval: (
    approvalId: string,
    action: McpApprovalAction,
    reason?: string,
  ) => Promise<void>;
  authorizeStepUp: (connectorId: string, requiredScope: string) => Promise<void>;
  dismissStepUp: (connectorId: string) => void;
}

const McpGovernanceContext = createContext<McpGovernanceContextValue | null>(null);

export function McpGovernanceProvider({ children }: { children: ReactNode }) {
  const { pushToast } = useToast();
  const { user, mcpConnectorsRef, refreshBoard } = useWorkspaceData();
  const [pendingMcpApprovals, setPendingMcpApprovals] = useState<McpApprovalRequestEvent[]>([]);
  const [pendingMcpStepUps, setPendingMcpStepUps] = useState<McpStepUpEvent[]>([]);

  useEffect(() => {
    if (!user) {
      setPendingMcpApprovals([]);
      setPendingMcpStepUps([]);
    }
  }, [user]);

  const enqueueApproval = useCallback((approval: McpApprovalRequestEvent) => {
    setPendingMcpApprovals((prev) => [
      ...prev.filter((item) => item.approvalId !== approval.approvalId),
      approval,
    ]);
  }, []);

  const clearApprovalsForTask = useCallback((taskId: string) => {
    setPendingMcpApprovals((prev) => prev.filter((item) => item.taskId !== taskId));
  }, []);

  const clearChiefApprovals = useCallback(() => {
    setPendingMcpApprovals((prev) => prev.filter((item) => Boolean(item.taskId)));
  }, []);

  const enqueueStepUp = useCallback((stepUp: McpStepUpEvent) => {
    setPendingMcpStepUps((prev) => [
      ...prev.filter(
        (s) => !(s.connectorId === stepUp.connectorId && (s.taskId ?? '') === (stepUp.taskId ?? '')),
      ),
      stepUp,
    ]);
  }, []);

  const respondApproval = useCallback(
    async (approvalId: string, action: McpApprovalAction, reason?: string) => {
      await resolveMcpApproval({ approvalId, action, reason });
      setPendingMcpApprovals((prev) => prev.filter((item) => item.approvalId !== approvalId));
    },
    [],
  );

  const authorizeStepUp = useCallback(
    async (connectorId: string, requiredScope: string) => {
      const connector = mcpConnectorsRef.current.find((c) => c.id === connectorId);
      if (!connector) {
        throw new Error('Connector was removed. Re-add it in Admin Settings → Connectors.');
      }
      const started = await startMcpOAuth({
        connectorId: connector.id,
        url: connector.url,
        oauthClientId: connector.oauthClientId || undefined,
        oauthScope: connector.oauthScope || undefined,
        extraScopes: requiredScope || undefined,
        oauthRegistrationMode: connector.oauthRegistrationMode,
      });
      const popupResult = await openMcpOAuthPopup({
        authorizeUrl: started.authorizeUrl,
        connectorId: connector.id,
        checkConnectedAfterClose: async () => {
          const st = await fetchMcpStatus([
            { id: connector.id, authType: connector.authType },
          ]);
          return st.connectors[connector.id]?.state === 'connected';
        },
      });
      if (!popupResult.ok) {
        throw new Error(popupResult.error || 'Step-up authorization did not complete.');
      }
      if (
        user &&
        (started.scope !== connector.oauthScope || started.clientId !== connector.oauthClientId)
      ) {
        await saveMcpConnector(user.uid, {
          ...connector,
          oauthClientId: started.clientId || connector.oauthClientId,
          oauthRegistrationMode: started.registrationMode || connector.oauthRegistrationMode,
          oauthScope: started.scope || connector.oauthScope,
        }).catch(() => {});
        await refreshBoard();
      }
      setPendingMcpStepUps((prev) => prev.filter((s) => s.connectorId !== connectorId));
      pushToast('success', `Authorized additional permissions for ${connector.name}.`);
    },
    [mcpConnectorsRef, pushToast, refreshBoard, user],
  );

  const dismissStepUp = useCallback((connectorId: string) => {
    setPendingMcpStepUps((prev) => prev.filter((s) => s.connectorId !== connectorId));
  }, []);

  const chiefPendingApprovals = useMemo(
    () => pendingMcpApprovals.filter((a) => !a.taskId),
    [pendingMcpApprovals],
  );

  const chiefPendingStepUps = useMemo(
    () => pendingMcpStepUps.filter((s) => !s.taskId),
    [pendingMcpStepUps],
  );

  const pendingApprovalTaskIds = useMemo(() => {
    const ids = new Set<string>();
    for (const a of pendingMcpApprovals) {
      if (a.taskId) ids.add(a.taskId);
    }
    return ids;
  }, [pendingMcpApprovals]);

  const value = useMemo<McpGovernanceContextValue>(
    () => ({
      pendingMcpApprovals,
      pendingMcpStepUps,
      chiefPendingApprovals,
      chiefPendingStepUps,
      pendingApprovalTaskIds,
      enqueueApproval,
      clearApprovalsForTask,
      clearChiefApprovals,
      enqueueStepUp,
      respondApproval,
      authorizeStepUp,
      dismissStepUp,
    }),
    [
      pendingMcpApprovals,
      pendingMcpStepUps,
      chiefPendingApprovals,
      chiefPendingStepUps,
      pendingApprovalTaskIds,
      enqueueApproval,
      clearApprovalsForTask,
      clearChiefApprovals,
      enqueueStepUp,
      respondApproval,
      authorizeStepUp,
      dismissStepUp,
    ],
  );

  return <McpGovernanceContext.Provider value={value}>{children}</McpGovernanceContext.Provider>;
}

export function useMcpGovernance(): McpGovernanceContextValue {
  const ctx = useContext(McpGovernanceContext);
  if (!ctx) throw new Error('useMcpGovernance must be used within McpGovernanceProvider');
  return ctx;
}
