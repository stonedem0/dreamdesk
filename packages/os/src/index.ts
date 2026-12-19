// L3.1 — Virtual filesystem
export { VirtualFS, isBinary, fileSize, bytesOf, textOf, blobsIn } from "./fs/VirtualFS";
export type { FSNode, FSFile, FSDir, FSEvent, WatchCallback, VirtualFSOptions, Snapshot } from "./fs/VirtualFS";
export { LocalStorageAdapter } from "./fs/FSAdapter";
export type { FSAdapter } from "./fs/FSAdapter";
export { useFSVersion } from "./fs/useFSVersion";
export { RecycleBin } from "./fs/RecycleBin";
export { Volume, checkLabel, MAX_LABEL } from "./fs/Volume";
export type { VolumeKind, VolumeOptions } from "./fs/Volume";
export { pickBackend, BundleBackend, MemoryBackend, LocalStorageBackend, IndexedDbBackend, OpfsBackend, MemoryBlobStore, LOCAL_STORAGE_CAPACITY } from "./fs/backends";
export { isDiskFull, persistStorage } from "./fs/space";
export { Floppy, FLOPPY_CAPACITY, FLOPPY_ENTRY } from "./fs/Floppy";
export { importFiles, uniqueName, droppedFiles, hasFiles, withoutTooBig, roomFor, readDropped, readText, isText, MAX_IMPORT, TEXT_EXTENSIONS } from "./fs/importFiles";
export type { Dropped, DroppedFiles } from "./fs/importFiles";
export type { FloppyOptions } from "./fs/Floppy";
export { zipFiles, crc32 } from "./fs/zip";
export type { ZipEntry } from "./fs/zip";
export type { DiskSpace } from "./fs/space";
export type { VolumeBackend, BackendName, BackendEnvironment, BlobStore } from "./fs/backends";
export type { BinItem } from "./fs/RecycleBin";

// L3.2 — Process manager
export { ProcessManager } from "./process/ProcessManager";
export type { Process, ProcessStatus, ProcessArgs, SpawnOptions, SavedProcess, WindowPosition } from "./process/ProcessManager";
export { useProcesses } from "./process/useProcesses";
export { appsForFile, fileExtension } from "./process/fileAssociations";
export { useProcessState, forgetProcessState, forgetAllProcessState } from "./process/processState";

// L3.3 — Shell engine
export { executeCommand, resolveDosPath, toDosPath, dosPrompt, SHELL_BANNER, SHELL_NAME, SHELL_VERSION } from "./shell/ShellEngine";
export type { ShellContext, ShellDrive, ShellResult } from "./shell/ShellEngine";

// React integration
export { OSProvider, useOS, useFS, useProcessManager } from "./hooks/OSProvider";
export type { OSProviderProps, AppDef } from "./hooks/OSProvider";
