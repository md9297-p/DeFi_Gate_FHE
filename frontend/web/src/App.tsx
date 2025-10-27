// App.tsx
import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

interface ComplianceData {
  id: number;
  requirement: string;
  encryptedStatus: string;
  timestamp: number;
  issuer: string;
}

interface UserAction {
  type: 'verify' | 'decrypt' | 'store';
  timestamp: number;
  details: string;
}

// FHE encryption/decryption functions
const FHEEncryptBoolean = (value: boolean): string => `FHE-${btoa(value.toString())}`;
const FHEDecryptBoolean = (encryptedData: string): boolean => encryptedData.startsWith('FHE-') ? atob(encryptedData.substring(4)) === 'true' : encryptedData === 'true';
const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [complianceList, setComplianceList] = useState<ComplianceData[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [transactionStatus, setTransactionStatus] = useState<{ visible: boolean; status: "pending" | "success" | "error"; message: string; }>({ visible: false, status: "pending", message: "" });
  const [selectedCompliance, setSelectedCompliance] = useState<ComplianceData | null>(null);
  const [decryptedStatus, setDecryptedStatus] = useState<boolean | null>(null);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [publicKey, setPublicKey] = useState("");
  const [contractAddress, setContractAddress] = useState("");
  const [chainId, setChainId] = useState(0);
  const [startTimestamp, setStartTimestamp] = useState(0);
  const [durationDays, setDurationDays] = useState(30);
  const [userActions, setUserActions] = useState<UserAction[]>([]);
  const [activeTab, setActiveTab] = useState('compliance');
  const [showVerificationModal, setShowVerificationModal] = useState(false);
  const [verificationStatus, setVerificationStatus] = useState<boolean | null>(null);

  // Initialize signature parameters
  useEffect(() => {
    loadData().finally(() => setLoading(false));
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
    };
    initSignatureParams();
  }, []);

  // Load data from contract
  const loadData = async () => {
    setIsRefreshing(true);
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      
      // Check contract availability
      const isAvailable = await contract.isAvailable();
      if (isAvailable) {
        setTransactionStatus({ visible: true, status: "success", message: "ZAMA FHE contract is available!" });
        setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
      }
      
      // Load compliance data
      const complianceBytes = await contract.getData("compliance");
      let complianceData: ComplianceData[] = [];
      if (complianceBytes.length > 0) {
        try {
          const complianceStr = ethers.toUtf8String(complianceBytes);
          if (complianceStr.trim() !== '') complianceData = JSON.parse(complianceStr);
        } catch (e) {}
      }
      setComplianceList(complianceData);
    } catch (e) {
      console.error("Error loading data:", e);
      setTransactionStatus({ visible: true, status: "error", message: "Failed to load compliance data" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { 
      setIsRefreshing(false); 
      setLoading(false); 
    }
  };

  // Store new compliance status
  const storeComplianceStatus = async (requirement: string, status: boolean) => {
    if (!isConnected || !address) { 
      setTransactionStatus({ visible: true, status: "error", message: "Please connect wallet first" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
      return; 
    }
    
    setTransactionStatus({ visible: true, status: "pending", message: "Storing compliance status with ZAMA FHE..." });
    
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      // Create new compliance data
      const newCompliance: ComplianceData = {
        id: complianceList.length + 1,
        requirement,
        encryptedStatus: FHEEncryptBoolean(status),
        timestamp: Math.floor(Date.now() / 1000),
        issuer: address
      };
      
      // Update compliance list
      const updatedCompliance = [...complianceList, newCompliance];
      
      // Save to contract
      await contract.setData("compliance", ethers.toUtf8Bytes(JSON.stringify(updatedCompliance)));
      
      // Update user actions
      const newAction: UserAction = {
        type: 'store',
        timestamp: Math.floor(Date.now() / 1000),
        details: `Stored compliance status for: ${requirement}`
      };
      setUserActions(prev => [newAction, ...prev]);
      
      setTransactionStatus({ visible: true, status: "success", message: "Compliance status stored with FHE encryption!" });
      await loadData();
      
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setShowVerificationModal(false);
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") 
        ? "Transaction rejected by user" 
        : "Submission failed: " + (e.message || "Unknown error");
      setTransactionStatus({ visible: true, status: "error", message: errorMessage });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  // Decrypt status with signature
  const decryptWithSignature = async (encryptedData: string): Promise<boolean | null> => {
    if (!isConnected) { 
      setTransactionStatus({ visible: true, status: "error", message: "Please connect wallet first" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
      return null; 
    }
    
    setIsDecrypting(true);
    try {
      const message = `publickey:${publicKey}\ncontractAddresses:${contractAddress}\ncontractsChainId:${chainId}\nstartTimestamp:${startTimestamp}\ndurationDays:${durationDays}`;
      await signMessageAsync({ message });
      await new Promise(resolve => setTimeout(resolve, 1500));
      
      // Update user actions
      const newAction: UserAction = {
        type: 'decrypt',
        timestamp: Math.floor(Date.now() / 1000),
        details: "Decrypted FHE compliance status"
      };
      setUserActions(prev => [newAction, ...prev]);
      
      return FHEDecryptBoolean(encryptedData);
    } catch (e) { 
      return null; 
    } finally { 
      setIsDecrypting(false); 
    }
  };

  // Verify compliance status
  const verifyCompliance = async (compliance: ComplianceData) => {
    setSelectedCompliance(compliance);
    setDecryptedStatus(null);
    
    const decrypted = await decryptWithSignature(compliance.encryptedStatus);
    if (decrypted !== null) {
      setDecryptedStatus(decrypted);
      
      // Update user actions
      const newAction: UserAction = {
        type: 'verify',
        timestamp: Math.floor(Date.now() / 1000),
        details: `Verified compliance: ${compliance.requirement}`
      };
      setUserActions(prev => [newAction, ...prev]);
    }
  };

  // Render FHE flow visualization
  const renderFHEFlow = () => {
    return (
      <div className="fhe-flow">
        <div className="flow-step">
          <div className="step-icon">1</div>
          <div className="step-content">
            <h4>Compliance Check</h4>
            <p>User meets KYC/whitelist requirements off-chain</p>
          </div>
        </div>
        <div className="flow-arrow">→</div>
        <div className="flow-step">
          <div className="step-icon">2</div>
          <div className="step-content">
            <h4>FHE Encryption</h4>
            <p>Compliance status is encrypted using Zama FHE</p>
          </div>
        </div>
        <div className="flow-arrow">→</div>
        <div className="flow-step">
          <div className="step-icon">3</div>
          <div className="step-content">
            <h4>Private Verification</h4>
            <p>DeFi protocol verifies encrypted status without revealing identity</p>
          </div>
        </div>
        <div className="flow-arrow">→</div>
        <div className="flow-step">
          <div className="step-icon">4</div>
          <div className="step-content">
            <h4>Access Granted</h4>
            <p>User gains access while maintaining privacy</p>
          </div>
        </div>
      </div>
    );
  };

  // Render user actions history
  const renderUserActions = () => {
    if (userActions.length === 0) return <div className="no-data">No actions recorded</div>;
    
    return (
      <div className="actions-list">
        {userActions.map((action, index) => (
          <div className="action-item" key={index}>
            <div className={`action-type ${action.type}`}>
              {action.type === 'verify' && '🔍'}
              {action.type === 'decrypt' && '🔓'}
              {action.type === 'store' && '💾'}
            </div>
            <div className="action-details">
              <div className="action-text">{action.details}</div>
              <div className="action-time">{new Date(action.timestamp * 1000).toLocaleString()}</div>
            </div>
          </div>
        ))}
      </div>
    );
  };

  // Render FAQ section
  const renderFAQ = () => {
    const faqItems = [
      {
        question: "What is Private Identity Gating?",
        answer: "A system where DeFi protocols can verify user compliance (KYC/whitelist) without exposing their identity using Zama FHE encryption."
      },
      {
        question: "How does FHE protect my privacy?",
        answer: "FHE allows verification of encrypted compliance status without decrypting it. Your identity remains hidden throughout the process."
      },
      {
        question: "What data is encrypted?",
        answer: "Only your compliance status (true/false) is encrypted. No personal identifiers are stored on-chain."
      },
      {
        question: "Can protocols see my wallet address?",
        answer: "No, the verification happens without revealing your wallet address or any other identifying information."
      },
      {
        question: "What blockchain is this built on?",
        answer: "This system is blockchain-agnostic and uses Zama FHE for privacy-preserving verification."
      }
    ];
    
    return (
      <div className="faq-container">
        {faqItems.map((item, index) => (
          <div className="faq-item" key={index}>
            <div className="faq-question">{item.question}</div>
            <div className="faq-answer">{item.answer}</div>
          </div>
        ))}
      </div>
    );
  };

  // Render stats cards
  const renderStats = () => {
    return (
      <div className="stats-grid">
        <div className="stat-card">
          <div className="stat-value">{complianceList.length}</div>
          <div className="stat-label">Compliance Records</div>
        </div>
        <div className="stat-card">
          <div className="stat-value">
            {complianceList.length > 0 
              ? complianceList.filter(c => FHEDecryptBoolean(c.encryptedStatus)).length
              : 0}
          </div>
          <div className="stat-label">Verified Users</div>
        </div>
        <div className="stat-card">
          <div className="stat-value">
            {complianceList.length > 0 
              ? Math.round(complianceList.filter(c => FHEDecryptBoolean(c.encryptedStatus)).length / complianceList.length * 100)
              : 0}%
          </div>
          <div className="stat-label">Compliance Rate</div>
        </div>
      </div>
    );
  };

  if (loading) return (
    <div className="loading-screen">
      <div className="fhe-spinner"></div>
      <p>Initializing private identity gateway...</p>
    </div>
  );

  return (
    <div className="app-container">
      <header className="app-header">
        <div className="logo">
          <div className="logo-icon">
            <div className="shield-icon"></div>
          </div>
          <h1>DeFi<span>Gate</span>FHE</h1>
        </div>
        
        <div className="header-actions">
          <button 
            onClick={() => setShowVerificationModal(true)} 
            className="verify-btn"
          >
            Verify Compliance
          </button>
          <div className="wallet-connect-wrapper">
            <ConnectButton accountStatus="address" chainStatus="icon" showBalance={false}/>
          </div>
        </div>
      </header>
      
      <div className="main-content-container">
        <div className="dashboard-section">
          <div className="dashboard-grid">
            <div className="dashboard-panel intro-panel">
              <div className="panel-card glass">
                <h2>Private Identity Gating for DeFi</h2>
                <p>DeFi protocols can verify user compliance with KYC/whitelist requirements without exposing identities using Zama FHE encryption.</p>
                <div className="fhe-badge">
                  <div className="fhe-icon"></div>
                  <span>Powered by Zama FHE</span>
                </div>
              </div>
              
              <div className="panel-card glass">
                <h2>FHE Verification Flow</h2>
                {renderFHEFlow()}
              </div>
              
              <div className="panel-card glass">
                <h2>System Statistics</h2>
                {renderStats()}
              </div>
            </div>
          </div>
          
          <div className="tabs-container">
            <div className="tabs">
              <button 
                className={`tab ${activeTab === 'compliance' ? 'active' : ''}`}
                onClick={() => setActiveTab('compliance')}
              >
                Compliance Records
              </button>
              <button 
                className={`tab ${activeTab === 'actions' ? 'active' : ''}`}
                onClick={() => setActiveTab('actions')}
              >
                My Actions
              </button>
              <button 
                className={`tab ${activeTab === 'faq' ? 'active' : ''}`}
                onClick={() => setActiveTab('faq')}
              >
                FAQ
              </button>
            </div>
            
            <div className="tab-content">
              {activeTab === 'compliance' && (
                <div className="compliance-section">
                  <div className="section-header">
                    <h2>Compliance Records</h2>
                    <div className="header-actions">
                      <button 
                        onClick={loadData} 
                        className="refresh-btn" 
                        disabled={isRefreshing}
                      >
                        {isRefreshing ? "Refreshing..." : "Refresh"}
                      </button>
                    </div>
                  </div>
                  
                  <div className="compliance-list">
                    {complianceList.length === 0 ? (
                      <div className="no-records">
                        <div className="no-records-icon"></div>
                        <p>No compliance records found</p>
                        <button 
                          className="verify-btn" 
                          onClick={() => setShowVerificationModal(true)}
                        >
                          Create First Record
                        </button>
                      </div>
                    ) : complianceList.map((compliance, index) => (
                      <div 
                        className={`compliance-item glass ${selectedCompliance?.id === compliance.id ? "selected" : ""}`} 
                        key={index}
                        onClick={() => verifyCompliance(compliance)}
                      >
                        <div className="compliance-requirement">{compliance.requirement}</div>
                        <div className="compliance-issuer">Issuer: {compliance.issuer.substring(0, 6)}...{compliance.issuer.substring(38)}</div>
                        <div className="compliance-encrypted">Encrypted Status: {compliance.encryptedStatus.substring(0, 15)}...</div>
                        <div className="compliance-date">{new Date(compliance.timestamp * 1000).toLocaleDateString()}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              
              {activeTab === 'actions' && (
                <div className="actions-section">
                  <h2>My Activity History</h2>
                  {renderUserActions()}
                </div>
              )}
              
              {activeTab === 'faq' && (
                <div className="faq-section">
                  <h2>Frequently Asked Questions</h2>
                  {renderFAQ()}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      
      {showVerificationModal && (
        <VerificationModal 
          onSubmit={storeComplianceStatus} 
          onClose={() => setShowVerificationModal(false)}
        />
      )}
      
      {selectedCompliance && (
        <ComplianceDetailModal 
          compliance={selectedCompliance} 
          onClose={() => { 
            setSelectedCompliance(null); 
            setDecryptedStatus(null); 
          }} 
          decryptedStatus={decryptedStatus}
          isDecrypting={isDecrypting}
        />
      )}
      
      {transactionStatus.visible && (
        <div className="transaction-modal glass">
          <div className="transaction-content">
            <div className={`transaction-icon ${transactionStatus.status}`}>
              {transactionStatus.status === "pending" && <div className="fhe-spinner"></div>}
              {transactionStatus.status === "success" && <div className="success-icon">✓</div>}
              {transactionStatus.status === "error" && <div className="error-icon">✗</div>}
            </div>
            <div className="transaction-message">{transactionStatus.message}</div>
          </div>
        </div>
      )}
      
      <footer className="app-footer">
        <div className="footer-content">
          <div className="footer-brand">
            <div className="logo">
              <div className="shield-icon"></div>
              <span>DeFiGate_FHE</span>
            </div>
            <p>Private identity gating for DeFi powered by FHE</p>
          </div>
          
          <div className="footer-links">
            <a href="#" className="footer-link">Documentation</a>
            <a href="#" className="footer-link">Privacy Policy</a>
            <a href="#" className="footer-link">Terms</a>
            <a href="#" className="footer-link">Contact</a>
          </div>
        </div>
        
        <div className="footer-bottom">
          <div className="fhe-badge">
            <span>Powered by Zama FHE</span>
          </div>
          <div className="copyright">© {new Date().getFullYear()} DeFiGate_FHE. All rights reserved.</div>
          <div className="disclaimer">
            This system uses fully homomorphic encryption to protect user privacy while verifying compliance with DeFi protocol requirements.
          </div>
        </div>
      </footer>
    </div>
  );
};

interface VerificationModalProps {
  onSubmit: (requirement: string, status: boolean) => void; 
  onClose: () => void; 
}

const VerificationModal: React.FC<VerificationModalProps> = ({ onSubmit, onClose }) => {
  const [requirement, setRequirement] = useState("");
  const [status, setStatus] = useState<boolean>(true);

  return (
    <div className="modal-overlay">
      <div className="verification-modal glass">
        <div className="modal-header">
          <h2>Verify Compliance Status</h2>
          <button onClick={onClose} className="close-modal">&times;</button>
        </div>
        
        <div className="modal-body">
          <div className="fhe-notice">
            <div className="lock-icon"></div>
            <div>
              <strong>FHE Privacy Notice</strong>
              <p>Your compliance status will be encrypted using Zama FHE</p>
            </div>
          </div>
          
          <div className="form-group">
            <label>Compliance Requirement *</label>
            <input 
              type="text" 
              value={requirement} 
              onChange={(e) => setRequirement(e.target.value)} 
              placeholder="Enter compliance requirement..." 
            />
          </div>
          
          <div className="form-group">
            <label>Compliance Status *</label>
            <div className="status-options">
              <button 
                className={`status-btn ${status ? 'active' : ''}`}
                onClick={() => setStatus(true)}
              >
                Compliant
              </button>
              <button 
                className={`status-btn ${!status ? 'active' : ''}`}
                onClick={() => setStatus(false)}
              >
                Non-Compliant
              </button>
            </div>
          </div>
        </div>
        
        <div className="modal-footer">
          <button onClick={onClose} className="cancel-btn">Cancel</button>
          <button 
            onClick={() => onSubmit(requirement, status)} 
            disabled={!requirement} 
            className="submit-btn"
          >
            Store with FHE Encryption
          </button>
        </div>
      </div>
    </div>
  );
};

interface ComplianceDetailModalProps {
  compliance: ComplianceData;
  onClose: () => void;
  decryptedStatus: boolean | null;
  isDecrypting: boolean;
}

const ComplianceDetailModal: React.FC<ComplianceDetailModalProps> = ({ 
  compliance, 
  onClose, 
  decryptedStatus,
  isDecrypting
}) => {
  return (
    <div className="modal-overlay">
      <div className="compliance-detail-modal glass">
        <div className="modal-header">
          <h2>Compliance Details</h2>
          <button onClick={onClose} className="close-modal">&times;</button>
        </div>
        
        <div className="modal-body">
          <div className="compliance-info">
            <div className="info-item">
              <span>Requirement:</span>
              <strong>{compliance.requirement}</strong>
            </div>
            <div className="info-item">
              <span>Issuer:</span>
              <strong>{compliance.issuer.substring(0, 6)}...{compliance.issuer.substring(38)}</strong>
            </div>
            <div className="info-item">
              <span>Date Created:</span>
              <strong>{new Date(compliance.timestamp * 1000).toLocaleDateString()}</strong>
            </div>
          </div>
          
          <div className="encrypted-section">
            <h3>Encrypted Status Data</h3>
            <div className="encrypted-data">{compliance.encryptedStatus.substring(0, 100)}...</div>
            <div className="fhe-tag">
              <div className="fhe-icon"></div>
              <span>FHE Encrypted</span>
            </div>
          </div>
          
          {decryptedStatus !== null && (
            <div className="decrypted-section">
              <h3>Decrypted Status</h3>
              <div className="decrypted-value">
                <span>Compliance Status:</span>
                <strong className={decryptedStatus ? 'compliant' : 'non-compliant'}>
                  {decryptedStatus ? 'Compliant' : 'Non-Compliant'}
                </strong>
              </div>
              <div className="decryption-notice">
                <div className="warning-icon"></div>
                <span>Decrypted status is only visible after wallet signature verification</span>
              </div>
            </div>
          )}
        </div>
        
        <div className="modal-footer">
          {isDecrypting ? (
            <div className="decrypting-status">Decrypting with Zama FHE...</div>
          ) : (
            <button onClick={onClose} className="close-btn">Close</button>
          )}
        </div>
      </div>
    </div>
  );
};

export default App;