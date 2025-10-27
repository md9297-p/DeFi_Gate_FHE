pragma solidity ^0.8.24;

import { FHE, euint32, ebool } from "@fhevm/solidity/lib/FHE.sol";
import { SepoliaConfig } from "@fhevm/solidity/config/ZamaConfig.sol";


contract DeFiGateFHE is SepoliaConfig {
    using FHE for euint32;
    using FHE for ebool;

    error NotOwner();
    error NotProvider();
    error Paused();
    error CooldownActive();
    error BatchNotOpen();
    error BatchClosed();
    error InvalidCooldown();
    error ReplayDetected();
    error StateMismatch();
    error InvalidProof();
    error NotInitialized();
    error InvalidBatchId();

    event ProviderAdded(address indexed provider);
    event ProviderRemoved(address indexed provider);
    event Paused(address account);
    event Unpaused(address account);
    event CooldownSet(uint256 oldCooldownSeconds, uint256 newCooldownSeconds);
    event BatchOpened(uint256 indexed batchId);
    event BatchClosed(uint256 indexed batchId);
    event UserComplianceSubmitted(address indexed user, uint256 indexed batchId, bytes32 encryptedComplianceData);
    event DecryptionRequested(uint256 indexed requestId, uint256 indexed batchId);
    event DecryptionCompleted(uint256 indexed requestId, uint256 indexed batchId, uint256 totalCompliant);

    struct DecryptionContext {
        uint256 batchId;
        bytes32 stateHash;
        bool processed;
    }

    address public owner;
    mapping(address => bool) public providers;
    bool public paused;
    uint256 public cooldownSeconds;
    mapping(address => uint256) public lastSubmissionTime;
    mapping(address => uint256) public lastDecryptionRequestTime;

    uint256 public currentBatchId;
    bool public batchOpen;
    mapping(uint256 => euint32) public encryptedComplianceCounts;
    mapping(uint256 => euint32) public encryptedThresholds;

    mapping(uint256 => DecryptionContext) public decryptionContexts;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyProvider() {
        if (!providers[msg.sender]) revert NotProvider();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert Paused();
        _;
    }

    modifier checkSubmissionCooldown() {
        if (block.timestamp < lastSubmissionTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        _;
    }

    modifier checkDecryptionRequestCooldown() {
        if (block.timestamp < lastDecryptionRequestTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        _;
    }

    constructor() {
        owner = msg.sender;
        providers[msg.sender] = true;
        emit ProviderAdded(msg.sender);
        cooldownSeconds = 60; // Default cooldown of 60 seconds
    }

    function addProvider(address _provider) external onlyOwner {
        providers[_provider] = true;
        emit ProviderAdded(_provider);
    }

    function removeProvider(address _provider) external onlyOwner {
        providers[_provider] = false;
        emit ProviderRemoved(_provider);
    }

    function pause() external onlyOwner whenNotPaused {
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external onlyOwner {
        paused = false;
        emit Unpaused(msg.sender);
    }

    function setCooldownSeconds(uint256 _cooldownSeconds) external onlyOwner {
        if (_cooldownSeconds == 0) revert InvalidCooldown();
        uint256 oldCooldown = cooldownSeconds;
        cooldownSeconds = _cooldownSeconds;
        emit CooldownSet(oldCooldown, _cooldownSeconds);
    }

    function openBatch() external onlyOwner whenNotPaused {
        if (batchOpen) revert BatchNotOpen(); // Cannot open if already open
        currentBatchId++;
        batchOpen = true;
        emit BatchOpened(currentBatchId);
    }

    function closeBatch() external onlyOwner whenNotPaused {
        if (!batchOpen) revert BatchClosed(); // Cannot close if not open
        batchOpen = false;
        emit BatchClosed(currentBatchId);
    }

    function setEncryptedThreshold(uint256 _batchId, euint32 _encryptedThreshold) external onlyProvider whenNotPaused {
        if (_batchId == 0 || _batchId > currentBatchId) revert InvalidBatchId();
        encryptedThresholds[_batchId] = _encryptedThreshold;
    }

    function submitEncryptedCompliance(uint256 _batchId, euint32 _encryptedComplianceStatus) external onlyProvider whenNotPaused checkSubmissionCooldown {
        if (_batchId == 0 || _batchId > currentBatchId) revert InvalidBatchId();
        if (!batchOpen) revert BatchClosed();

        lastSubmissionTime[msg.sender] = block.timestamp;

        // Initialize encryptedComplianceCounts[_batchId] if it's the first submission for this batch
        if (!FHE.isInitialized(encryptedComplianceCounts[_batchId])) {
            encryptedComplianceCounts[_batchId] = FHE.asEuint32(0);
        }
        encryptedComplianceCounts[_batchId] = encryptedComplianceCounts[_batchId].add(_encryptedComplianceStatus);

        emit UserComplianceSubmitted(msg.sender, _batchId, FHE.toBytes32(_encryptedComplianceStatus));
    }

    function requestBatchVerification(uint256 _batchId) external onlyProvider whenNotPaused checkDecryptionRequestCooldown {
        if (_batchId == 0 || _batchId > currentBatchId) revert InvalidBatchId();
        if (batchOpen) revert BatchNotOpen(); // Batch must be closed for verification

        if (!FHE.isInitialized(encryptedComplianceCounts[_batchId])) revert NotInitialized();
        if (!FHE.isInitialized(encryptedThresholds[_batchId])) revert NotInitialized();

        euint32 totalCompliant = encryptedComplianceCounts[_batchId];
        euint32 threshold = encryptedThresholds[_batchId];
        ebool isBatchCompliant = totalCompliant.ge(threshold);

        bytes32[] memory cts = new bytes32[](3);
        cts[0] = FHE.toBytes32(totalCompliant);
        cts[1] = FHE.toBytes32(threshold);
        cts[2] = FHE.toBytes32(isBatchCompliant);

        bytes32 stateHash = keccak256(abi.encode(cts, address(this)));

        uint256 requestId = FHE.requestDecryption(cts, this.myCallback.selector);
        decryptionContexts[requestId] = DecryptionContext({ batchId: _batchId, stateHash: stateHash, processed: false });
        lastDecryptionRequestTime[msg.sender] = block.timestamp;

        emit DecryptionRequested(requestId, _batchId);
    }

    function myCallback(uint256 requestId, bytes memory cleartexts, bytes memory proof) public {
        DecryptionContext storage ctx = decryptionContexts[requestId];

        // Replay guard
        if (ctx.processed) revert ReplayDetected();

        // State verification
        // Rebuild cts array in the exact same order as in requestBatchVerification
        euint32 totalCompliant = encryptedComplianceCounts[ctx.batchId];
        euint32 threshold = encryptedThresholds[ctx.batchId];
        ebool isBatchCompliant = totalCompliant.ge(threshold); // Recompute the FHE operation

        bytes32[] memory cts = new bytes32[](3);
        cts[0] = FHE.toBytes32(totalCompliant);
        cts[1] = FHE.toBytes32(threshold);
        cts[2] = FHE.toBytes32(isBatchCompliant);

        bytes32 currentHash = keccak256(abi.encode(cts, address(this)));
        if (currentHash != ctx.stateHash) {
            revert StateMismatch();
        }

        // Proof verification
        if (!FHE.checkSignatures(requestId, cleartexts, proof)) {
            revert InvalidProof();
        }

        // Decode cleartexts
        // cleartexts is abi.encodePacked(uint256(totalCompliant), uint256(threshold), bool(isBatchCompliant))
        // Each uint256 is 32 bytes, bool is 1 byte. Total 65 bytes.
        // This assumes the FHE scheme encrypts euint32 as 32 bytes and ebool as 1 byte in cleartext.
        uint256 totalCompliantCleartext = uint256(bytes32(cleartexts[0:32]));
        // bool isBatchCompliantCleartext = uint8(cleartexts[64:65]) != 0;

        ctx.processed = true;
        emit DecryptionCompleted(requestId, ctx.batchId, totalCompliantCleartext);
    }

    function _hashCiphertexts(bytes32[] memory _cts) internal pure returns (bytes32) {
        return keccak256(abi.encode(_cts, address(this)));
    }

    function _initIfNeeded(euint32 _value, uint256 _initialValue) internal returns (euint32) {
        if (!FHE.isInitialized(_value)) {
            _value = FHE.asEuint32(_initialValue);
        }
        return _value;
    }

    function _requireInitialized(euint32 _value) internal pure {
        if (!FHE.isInitialized(_value)) {
            revert NotInitialized();
        }
    }
}