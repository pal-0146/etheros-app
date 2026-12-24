// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title EtherosDataVault
/// @notice On-chain registry for IPFS-backed data assets. Each asset anchors an IPFS CID
///         and a SHA-256 content hash, and is either Public (free), Paid (multi-buyer ETH
///         purchase) or Private (owner-curated wallet allow-list).
/// @dev    Payments use the pull pattern: proceeds are credited to `pendingWithdrawals`
///         and claimed via {withdraw}. Purchased access is irrevocable; granted access can
///         be revoked by the asset owner at any time.
contract EtherosDataVault is Ownable, Pausable, ReentrancyGuard {
    // ---------------------------------------------------------------------
    // Constants
    // ---------------------------------------------------------------------

    string public constant VERSION = "2.0.0";
    uint16 public constant MAX_FEE_BPS = 1_000; // 10%
    uint256 public constant MAX_BATCH = 100;
    uint256 public constant MAX_PAGE = 100;
    uint256 public constant MAX_CID_LENGTH = 128;
    uint256 public constant MAX_TITLE_LENGTH = 200;
    uint256 public constant MAX_DESCRIPTION_LENGTH = 2_000;
    uint256 public constant MAX_MIME_LENGTH = 100;

    // ---------------------------------------------------------------------
    // Types
    // ---------------------------------------------------------------------

    enum Visibility {
        Public,
        Paid,
        Private
    }

    enum AccessKind {
        None,
        Granted,
        Purchased
    }

    enum DeliveryMode {
        Downloadable,
        ComputeOnly,
        Both
    }

    struct Asset {
        uint256 id;
        address owner;
        string cid;
        bytes32 contentHash;
        string title;
        string description;
        string mimeType;
        uint256 fileSize;
        Visibility visibility;
        DeliveryMode deliveryMode;
        uint256 price;
        bool encrypted;
        bool active;
        uint64 createdAt;
        uint64 updatedAt;
        uint256 accessCount;
    }

    struct PublishParams {
        string cid;
        bytes32 contentHash;
        string title;
        string description;
        string mimeType;
        uint256 fileSize;
        Visibility visibility;
        DeliveryMode deliveryMode;
        uint256 price;
        bool encrypted;
    }

    // ---------------------------------------------------------------------
    // Storage
    // ---------------------------------------------------------------------

    uint256 public totalAssets;
    uint256 public totalComputeJobs;
    uint16 public platformFeeBps;
    address public feeRecipient;

    mapping(uint256 => Asset) private _assets;
    mapping(uint256 => mapping(address => AccessKind)) private _access;
    mapping(address => uint256[]) private _ownerAssets;
    mapping(address => uint256) public pendingWithdrawals;

    // ---------------------------------------------------------------------
    // Events
    // ---------------------------------------------------------------------

    event AssetPublished(
        uint256 indexed id,
        address indexed owner,
        string cid,
        bytes32 contentHash,
        Visibility visibility,
        DeliveryMode deliveryMode,
        uint256 price,
        bool encrypted
    );
    event ComputeJobRecorded(
        uint256 indexed jobId,
        uint256 indexed assetId,
        address indexed runner,
        string scriptCid,
        string resultCid,
        bytes32 resultHash
    );
    event AssetUpdated(uint256 indexed id, string title, string description, uint256 price);
    event AssetStatusChanged(uint256 indexed id, bool active);
    event AccessPurchased(
        uint256 indexed id,
        address indexed buyer,
        address indexed owner,
        uint256 price,
        uint256 fee
    );
    event AccessGranted(uint256 indexed id, address indexed owner, address indexed grantee);
    event AccessRevoked(uint256 indexed id, address indexed owner, address indexed grantee);
    event Withdrawal(address indexed account, uint256 amount);
    event PlatformFeeUpdated(uint16 feeBps);
    event FeeRecipientUpdated(address indexed feeRecipient);

    // ---------------------------------------------------------------------
    // Errors
    // ---------------------------------------------------------------------

    error AssetNotFound(uint256 id);
    error NotAssetOwner(uint256 id, address caller);
    error AssetInactive(uint256 id);
    error NotForSale(uint256 id);
    error InvalidCid();
    error InvalidContentHash();
    error InvalidTitle();
    error InvalidDescription();
    error InvalidMimeType();
    error InvalidFileSize();
    error InvalidPrice();
    error InvalidAddress();
    error IncorrectPayment(uint256 expected, uint256 received);
    error OwnerCannotPurchase();
    error AlreadyPurchased();
    error AlreadyHasAccess(address account);
    error NotGranted(address account);
    error InvalidBatchSize(uint256 size, uint256 max);
    error FeeTooHigh(uint16 feeBps, uint16 max);
    error NothingToWithdraw();
    error TransferFailed();
    error StatusUnchanged();
    error AccessDenied(uint256 id, address caller);
    error ComputeNotAllowed(uint256 id);

    // ---------------------------------------------------------------------
    // Constructor
    // ---------------------------------------------------------------------

    constructor(address initialOwner, address initialFeeRecipient, uint16 initialFeeBps) Ownable(initialOwner) {
        if (initialFeeRecipient == address(0)) revert InvalidAddress();
        if (initialFeeBps > MAX_FEE_BPS) revert FeeTooHigh(initialFeeBps, MAX_FEE_BPS);
        feeRecipient = initialFeeRecipient;
        platformFeeBps = initialFeeBps;
    }

    // ---------------------------------------------------------------------
    // Modifiers / internal helpers
    // ---------------------------------------------------------------------

    modifier onlyAssetOwner(uint256 id) {
        Asset storage a = _requireAsset(id);
        if (a.owner != msg.sender) revert NotAssetOwner(id, msg.sender);
        _;
    }

    function _requireAsset(uint256 id) internal view returns (Asset storage a) {
        a = _assets[id];
        if (a.owner == address(0)) revert AssetNotFound(id);
    }

    function _validatePrice(Visibility visibility, uint256 price) internal pure {
        if (visibility == Visibility.Paid) {
            if (price == 0) revert InvalidPrice();
        } else if (price != 0) {
            revert InvalidPrice();
        }
    }

    function _validateText(string calldata title, string calldata description) internal pure {
        uint256 titleLen = bytes(title).length;
        if (titleLen == 0 || titleLen > MAX_TITLE_LENGTH) revert InvalidTitle();
        if (bytes(description).length > MAX_DESCRIPTION_LENGTH) revert InvalidDescription();
    }

    function _grant(uint256 id, address grantee, bool strict) internal returns (bool) {
        Asset storage a = _assets[id];
        if (grantee == address(0) || grantee == a.owner) revert InvalidAddress();
        if (_access[id][grantee] != AccessKind.None) {
            if (strict) revert AlreadyHasAccess(grantee);
            return false;
        }
        _access[id][grantee] = AccessKind.Granted;
        a.accessCount += 1;
        emit AccessGranted(id, msg.sender, grantee);
        return true;
    }

    // ---------------------------------------------------------------------
    // Asset lifecycle
    // ---------------------------------------------------------------------

    /// @notice Anchor a new IPFS asset on-chain.
    function publishAsset(PublishParams calldata p) external whenNotPaused returns (uint256 id) {
        uint256 cidLen = bytes(p.cid).length;
        if (cidLen == 0 || cidLen > MAX_CID_LENGTH) revert InvalidCid();
        if (p.contentHash == bytes32(0)) revert InvalidContentHash();
        _validateText(p.title, p.description);
        if (bytes(p.mimeType).length > MAX_MIME_LENGTH) revert InvalidMimeType();
        if (p.fileSize == 0) revert InvalidFileSize();
        _validatePrice(p.visibility, p.price);

        id = ++totalAssets;
        Asset storage a = _assets[id];
        a.id = id;
        a.owner = msg.sender;
        a.cid = p.cid;
        a.contentHash = p.contentHash;
        a.title = p.title;
        a.description = p.description;
        a.mimeType = p.mimeType;
        a.fileSize = p.fileSize;
        a.visibility = p.visibility;
        a.deliveryMode = p.deliveryMode;
        a.price = p.price;
        a.encrypted = p.encrypted;
        a.active = true;
        a.createdAt = uint64(block.timestamp);
        a.updatedAt = uint64(block.timestamp);

        _ownerAssets[msg.sender].push(id);

        emit AssetPublished(
            id,
            msg.sender,
            p.cid,
            p.contentHash,
            p.visibility,
            p.deliveryMode,
            p.price,
            p.encrypted
        );
    }

    /// @notice Anchor a verifiable Compute-to-Data job receipt on-chain for an authorized runner.
    function recordComputeJob(
        uint256 assetId,
        string calldata scriptCid,
        string calldata resultCid,
        bytes32 resultHash
    ) external whenNotPaused returns (uint256 jobId) {
        Asset storage a = _requireAsset(assetId);
        if (!hasAccess(assetId, msg.sender)) revert AccessDenied(assetId, msg.sender);
        if (a.deliveryMode == DeliveryMode.Downloadable && msg.sender != a.owner) {
            revert ComputeNotAllowed(assetId);
        }
        uint256 sLen = bytes(scriptCid).length;
        uint256 rLen = bytes(resultCid).length;
        if (sLen == 0 || sLen > MAX_CID_LENGTH || rLen == 0 || rLen > MAX_CID_LENGTH) {
            revert InvalidCid();
        }
        if (resultHash == bytes32(0)) revert InvalidContentHash();

        jobId = ++totalComputeJobs;
        emit ComputeJobRecorded(jobId, assetId, msg.sender, scriptCid, resultCid, resultHash);
    }

    /// @notice Update an asset's title, description and price (price rules follow visibility).
    function updateAsset(
        uint256 id,
        string calldata title,
        string calldata description,
        uint256 price
    ) external onlyAssetOwner(id) {
        _validateText(title, description);
        Asset storage a = _assets[id];
        _validatePrice(a.visibility, price);
        a.title = title;
        a.description = description;
        a.price = price;
        a.updatedAt = uint64(block.timestamp);
        emit AssetUpdated(id, title, description, price);
    }

    /// @notice Delist (inactive) or relist (active) an asset. Purchasers keep access when delisted.
    function setAssetActive(uint256 id, bool active) external onlyAssetOwner(id) {
        Asset storage a = _assets[id];
        if (a.active == active) revert StatusUnchanged();
        a.active = active;
        a.updatedAt = uint64(block.timestamp);
        emit AssetStatusChanged(id, active);
    }

    // ---------------------------------------------------------------------
    // Access control
    // ---------------------------------------------------------------------

    /// @notice Purchase irrevocable access to a Paid asset.
    function purchaseAccess(uint256 id) external payable nonReentrant whenNotPaused {
        Asset storage a = _requireAsset(id);
        if (!a.active) revert AssetInactive(id);
        if (a.visibility != Visibility.Paid) revert NotForSale(id);
        if (msg.sender == a.owner) revert OwnerCannotPurchase();
        AccessKind current = _access[id][msg.sender];
        if (current == AccessKind.Purchased) revert AlreadyPurchased();
        if (msg.value != a.price) revert IncorrectPayment(a.price, msg.value);

        _access[id][msg.sender] = AccessKind.Purchased;
        if (current == AccessKind.None) a.accessCount += 1;

        uint256 fee = (msg.value * platformFeeBps) / 10_000;
        if (fee > 0) pendingWithdrawals[feeRecipient] += fee;
        pendingWithdrawals[a.owner] += msg.value - fee;

        emit AccessPurchased(id, msg.sender, a.owner, msg.value, fee);
    }

    /// @notice Grant revocable access to a single wallet.
    function grantAccess(uint256 id, address grantee) external onlyAssetOwner(id) {
        _grant(id, grantee, true);
    }

    /// @notice Grant revocable access to many wallets; wallets that already have access are skipped.
    function grantAccessBatch(uint256 id, address[] calldata grantees)
        external
        onlyAssetOwner(id)
        returns (uint256 granted)
    {
        uint256 n = grantees.length;
        if (n == 0 || n > MAX_BATCH) revert InvalidBatchSize(n, MAX_BATCH);
        for (uint256 i = 0; i < n; ++i) {
            if (_grant(id, grantees[i], false)) ++granted;
        }
    }

    /// @notice Revoke previously granted access. Purchased access cannot be revoked.
    function revokeAccess(uint256 id, address grantee) external onlyAssetOwner(id) {
        if (_access[id][grantee] != AccessKind.Granted) revert NotGranted(grantee);
        _access[id][grantee] = AccessKind.None;
        _assets[id].accessCount -= 1;
        emit AccessRevoked(id, msg.sender, grantee);
    }

    /// @notice Whether `account` may read asset `id`.
    function hasAccess(uint256 id, address account) public view returns (bool) {
        Asset storage a = _assets[id];
        if (a.owner == address(0)) return false;
        if (account == a.owner) return true;
        AccessKind kind = _access[id][account];
        if (kind == AccessKind.Purchased) return true;
        if (!a.active) return false;
        if (a.visibility == Visibility.Public) return true;
        return kind == AccessKind.Granted;
    }

    /// @notice Raw access record for `account` on asset `id`.
    function accessKindOf(uint256 id, address account) external view returns (AccessKind) {
        return _access[id][account];
    }

    // ---------------------------------------------------------------------
    // Payments
    // ---------------------------------------------------------------------

    /// @notice Withdraw all accumulated proceeds.
    function withdraw() external nonReentrant {
        uint256 amount = pendingWithdrawals[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        pendingWithdrawals[msg.sender] = 0;
        (bool ok, ) = payable(msg.sender).call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Withdrawal(msg.sender, amount);
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

    function getAsset(uint256 id) external view returns (Asset memory) {
        return _requireAsset(id);
    }

    /// @notice Paginated asset listing (ids `offset + 1` .. `offset + limit`), capped at MAX_PAGE.
    function getAssets(uint256 offset, uint256 limit) external view returns (Asset[] memory page) {
        uint256 total = totalAssets;
        if (offset >= total || limit == 0) return new Asset[](0);
        if (limit > MAX_PAGE) limit = MAX_PAGE;
        uint256 end = offset + limit;
        if (end > total) end = total;
        page = new Asset[](end - offset);
        for (uint256 i = offset; i < end; ++i) {
            page[i - offset] = _assets[i + 1];
        }
    }

    function getAssetIdsByOwner(address owner_) external view returns (uint256[] memory) {
        return _ownerAssets[owner_];
    }

    // ---------------------------------------------------------------------
    // Admin
    // ---------------------------------------------------------------------

    function setPlatformFee(uint16 feeBps) external onlyOwner {
        if (feeBps > MAX_FEE_BPS) revert FeeTooHigh(feeBps, MAX_FEE_BPS);
        platformFeeBps = feeBps;
        emit PlatformFeeUpdated(feeBps);
    }

    function setFeeRecipient(address recipient) external onlyOwner {
        if (recipient == address(0)) revert InvalidAddress();
        feeRecipient = recipient;
        emit FeeRecipientUpdated(recipient);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }
}
