import { useEffect, useRef, useState } from "react";
import { UploadCloud, Loader2, FileUp, X, CheckCircle2, AlertCircle, FolderPlus, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { uploadFileToHub, listVersionFiles, formatBytes } from "@/lib/api";
import { getExecutableFileVersion } from "@/lib/peVersion";

let _uid = 0;
const uid = () => `${Date.now()}-${_uid++}`;

// Suggest the next version: bump the minor and reset patch (1.5.0 -> 1.6.0).
// Falls back to 1.0.0 (new module) or the raw latest string for non-semver.
const suggestVersion = (latest) => {
  if (!latest) return "1.0.0";
  const m = String(latest).match(/^(\d+)\.(\d+)(?:\.(\d+))?(.*)$/);
  if (m) return `${m[1]}.${Number(m[2]) + 1}.0`;
  return latest;
};

const sanitizeSegment = (s) => s.trim().replace(/[/\\]/g, "").replace(/\s+/g, "-");

export const UploadModal = ({ open, onOpenChange, modules, defaultModule, createModuleOnOpen, idToken, uploaderName, uploaderEmail, onUploaded }) => {
  const [module, setModule] = useState(defaultModule || "");
  const [newModuleMode, setNewModuleMode] = useState(false);
  const [version, setVersion] = useState("1.0.0");
  const [items, setItems] = useState([]); // { id, file, progress, status }
  const [existingNames, setExistingNames] = useState([]);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const autoVersionRef = useRef("");
  const itemsRef = useRef([]);
  const versionManuallyEditedRef = useRef(false);
  const fileScanSessionRef = useRef(0);
  const versionConflictNotifiedRef = useRef(false);
  const duplicateVersionNotifiedRef = useRef("");

  const suggestFor = (modName) => {
    const m = modules.find((x) => x.module === modName);
    return suggestVersion(m?.latest_version);
  };

  useEffect(() => {
    if (!open) {
      fileScanSessionRef.current += 1;
      return;
    }
    fileScanSessionRef.current += 1;
    const initialNewModuleMode = createModuleOnOpen || modules.length === 0;
    const initial = initialNewModuleMode ? "" : defaultModule || modules[0]?.module || "";
    setModule(initial);
    setNewModuleMode(initialNewModuleMode);
    const s = initialNewModuleMode ? suggestVersion(null) : suggestFor(initial);
    setVersion(s);
    autoVersionRef.current = s;
    itemsRef.current = [];
    setItems([]);
    setExistingNames([]);
    setBusy(false);
    versionManuallyEditedRef.current = false;
    versionConflictNotifiedRef.current = false;
    duplicateVersionNotifiedRef.current = "";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defaultModule, createModuleOnOpen, modules]);

  // Overwrite guard: check what already exists at module/version.
  useEffect(() => {
    if (!open) return;
    const mod = sanitizeSegment(module);
    const ver = sanitizeSegment(version);
    if (!mod || !ver) {
      setExistingNames([]);
      return;
    }
    let active = true;
    const t = setTimeout(async () => {
      try {
        const existing = await listVersionFiles(mod, ver, idToken);
        if (active) setExistingNames(existing.map((f) => f.name));
      } catch {
        if (active) setExistingNames([]);
      }
    }, 400);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [open, module, version, idToken]);

  const onModuleChange = (val) => {
    setModule(val);
    if (!versionManuallyEditedRef.current && (!version || version === autoVersionRef.current)) {
      const s = suggestFor(val);
      setVersion(s);
      autoVersionRef.current = s;
    }
  };

  const addFiles = (fileList) => {
    // One file per upload: a new selection replaces the previous one.
    const file = Array.from(fileList || [])[0];
    if (!file || busy) return;
    if (!file.name.toLowerCase().endsWith(".exe")) {
      toast.error("Only .exe files can be uploaded");
      return;
    }
    const session = fileScanSessionRef.current;
    versionConflictNotifiedRef.current = false;

    const added = [{
      id: uid(),
      file,
      fileVersion: null,
      checkingVersion: true,
      progress: 0,
      status: "pending",
      error: "",
    }];
    itemsRef.current = added;
    setItems(added);

    added.filter((item) => item.checkingVersion).forEach((item) => {
      const finishVersionScan = (fileVersion) => {
        if (session !== fileScanSessionRef.current) return;
        const currentItems = itemsRef.current;
        if (!currentItems.some((current) => current.id === item.id)) return;
        const updatedItems = currentItems.map((current) =>
          current.id === item.id
            ? { ...current, fileVersion, checkingVersion: false }
            : current,
        );
        itemsRef.current = updatedItems;
        setItems(updatedItems);

        if (fileVersion && !versionManuallyEditedRef.current) {
          const versionedExecutable = updatedItems.find((current) => current.fileVersion);
          setVersion(versionedExecutable.fileVersion);
          autoVersionRef.current = versionedExecutable.fileVersion;
        }
        if (!fileVersion) {
          toast.warning(`No embedded file version found in ${item.file.name}`);
        }

        const versions = new Set(
          updatedItems.map((current) => current.fileVersion).filter(Boolean),
        );
        if (versions.size > 1 && !versionConflictNotifiedRef.current) {
          versionConflictNotifiedRef.current = true;
          toast.warning("Selected executables have different file versions.");
        }
      };

      getExecutableFileVersion(item.file)
        .then(finishVersionScan)
        .catch(() => finishVersionScan(null));
    });
  };

  const removeItem = (id) => {
    const nextItems = itemsRef.current.filter((item) => item.id !== id);
    itemsRef.current = nextItems;
    setItems(nextItems);
    if (new Set(nextItems.map((item) => item.fileVersion).filter(Boolean)).size < 2) {
      versionConflictNotifiedRef.current = false;
    }
    if (!versionManuallyEditedRef.current) {
      const versionedExecutable = nextItems.find((item) => item.fileVersion);
      const nextVersion = versionedExecutable?.fileVersion || suggestFor(module);
      setVersion(nextVersion);
      autoVersionRef.current = nextVersion;
    }
  };

  const onDrop = (e) => {
    e.preventDefault();
    setDragging(false);
    addFiles(e.dataTransfer.files);
  };

  const setProgress = (id, patch) => {
    const nextItems = itemsRef.current.map((item) =>
      item.id === id ? { ...item, ...patch } : item,
    );
    itemsRef.current = nextItems;
    setItems(nextItems);
  };

  const incomingNames = items.map((i) => i.file.name);
  const collisions = incomingNames.filter((n) => existingNames.includes(n));
  const selectedModule = modules.find(
    (item) => sanitizeSegment(item.module) === sanitizeSegment(module),
  );
  const duplicateExecutable = items.find(
    (item) =>
      item.fileVersion && selectedModule?.versions?.includes(item.fileVersion),
  );

  useEffect(() => {
    if (!open || !duplicateExecutable) {
      duplicateVersionNotifiedRef.current = "";
      return;
    }

    const key = `${sanitizeSegment(module)}:${duplicateExecutable.fileVersion}`;
    if (duplicateVersionNotifiedRef.current === key) return;

    duplicateVersionNotifiedRef.current = key;
    toast.error(
      `Version ${duplicateExecutable.fileVersion} has already been submitted for ${module}. Remove the duplicate executable or choose another module.`,
    );
  }, [open, module, duplicateExecutable]);

  const submit = async () => {
    const mod = sanitizeSegment(module);
    const ver = version.trim();
    if (duplicateExecutable) {
      toast.error(
        `Version ${duplicateExecutable.fileVersion} has already been submitted for ${mod}.`,
      );
      return;
    }
    if (!mod || items.length === 0) {
      toast.error("Enter a module and choose a file");
      return;
    }
    const it = items[0];
    setBusy(true);
    try {
      setProgress(it.id, { status: "uploading", progress: 0, error: "" });
      const result = await uploadFileToHub(mod, it.file, ver, idToken, (p) =>
        setProgress(it.id, { progress: p }),
      );
      setProgress(it.id, { status: "done", progress: 100 });
      toast.success(`Uploaded ${result.fileName || it.file.name} to ${result.module || mod}/${result.version || ver}`);
      onUploaded?.();
      onOpenChange(false);
    } catch (err) {
      const message = err?.message || "Upload failed";
      setProgress(it.id, { status: "error", error: message });
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };
  const targetLabel = `${sanitizeSegment(module) || "<module>"}/${sanitizeSegment(version) || "<version>"}/`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="upload-modal" className="max-h-[90vh] overflow-y-auto border-border bg-popover/95 backdrop-blur-xl sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-mono text-lg text-slate-50">
            {newModuleMode ? <FolderPlus className="h-5 w-5 text-primary" /> : <UploadCloud className="h-5 w-5 text-primary" />}
            {newModuleMode ? "Create Module" : "Upload Artifacts"}
          </DialogTitle>
          <DialogDescription className="font-sans text-xs text-muted-foreground">
            {newModuleMode ? "Choose a module name and upload files to " : "Admin only. The file is sent to VerticeHub as "}
            <span className="font-mono text-slate-200">{targetLabel}</span>
            {newModuleMode ? " to create it." : "."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* Module */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">Module</Label>
              <button
                type="button"
                data-testid="toggle-new-module"
                onClick={() => {
                  const next = !newModuleMode;
                  setNewModuleMode(next);
                  if (next) {
                    setModule("");
                    versionManuallyEditedRef.current = false;
                    const s =
                      itemsRef.current.find((item) => item.fileVersion)?.fileVersion ||
                      suggestVersion(null);
                    setVersion(s);
                    autoVersionRef.current = s;
                  } else {
                    versionManuallyEditedRef.current = false;
                    onModuleChange(modules[0]?.module || "");
                    const detectedVersion = itemsRef.current.find((item) => item.fileVersion)?.fileVersion;
                    if (detectedVersion) {
                      setVersion(detectedVersion);
                      autoVersionRef.current = detectedVersion;
                    }
                  }
                }}
                className="flex items-center gap-1 font-mono text-[10px] uppercase tracking-wider text-primary hover:text-primary/80"
              >
                {newModuleMode ? <X className="h-3 w-3" /> : <FolderPlus className="h-3 w-3" />}
                {newModuleMode ? "Pick existing" : "New module"}
              </button>
            </div>
            {newModuleMode ? (
              <Input
                data-testid="upload-module-input"
                value={module}
                onChange={(e) => onModuleChange(e.target.value)}
                placeholder="e.g. EFolha"
                className="border-border bg-background/60 font-mono text-sm text-slate-200"
              />
            ) : (
              <>
                <Input
                  data-testid="upload-module-input"
                  list="module-suggestions"
                  value={module}
                  onChange={(e) => onModuleChange(e.target.value)}
                  placeholder="Select or type a module"
                  className="border-border bg-background/60 font-mono text-sm text-slate-200"
                />
                <datalist id="module-suggestions">
                  {modules.map((m) => (
                    <option key={m.module} value={m.module} />
                  ))}
                </datalist>
              </>
            )}
          </div>

          {/* Version (free text) */}
          <div className="space-y-1.5">
            <Label className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
              Version (read from the .exe; optional, must match it)
            </Label>
            <Input
              data-testid="upload-version-input"
              value={version}
              onChange={(e) => {
                versionManuallyEditedRef.current = true;
                setVersion(e.target.value);
              }}
              placeholder="e.g. 1.6.0"
              className="border-border bg-background/60 font-mono text-sm text-slate-200"
            />
          </div>

          {/* Overwrite guard */}
          {existingNames.length > 0 && (
            <div
              data-testid="overwrite-warning"
              className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 font-mono text-[11px] text-amber-300"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div>
                This version already contains {existingNames.length} file(s).
                {collisions.length > 0 && (
                  <span className="text-amber-200"> {collisions.length} will be overwritten: {collisions.join(", ")}</span>
                )}
              </div>
            </div>
          )}

          {/* Dropzone */}
          <div className="space-y-1.5">
            <Label className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">Files</Label>
            <label
              htmlFor="upload-file-input"
              data-testid="upload-dropzone"
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-7 text-center transition-colors ${
                dragging
                  ? "border-primary bg-primary/10"
                  : "border-border bg-background/40 hover:border-primary/40 hover:bg-secondary/30"
              }`}
            >
              <FileUp className={`h-6 w-6 ${dragging ? "text-primary" : "text-primary/80"}`} />
              <span className="font-mono text-xs text-slate-300">
                {dragging ? "Drop file here" : "Drag & drop or click to choose a .exe file"}
              </span>
              <input
                id="upload-file-input"
                data-testid="upload-file-input"
                type="file"
                className="hidden"
                onChange={(e) => {
                  addFiles(e.target.files);
                  e.target.value = "";
                }}
              />
            </label>

            {items.length > 0 && (
              <div className="max-h-56 space-y-2 overflow-y-auto pt-1">
                {items.map((it) => (
                  <div
                    key={it.id}
                    data-testid={`upload-file-item-${it.file.name}`}
                    className="rounded-md border border-border bg-background/40 px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-xs text-slate-200">{it.file.name}</span>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="font-mono text-[10px] text-muted-foreground">{formatBytes(it.file.size)}</span>
                        {it.status === "done" && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
                        {it.status === "error" && <AlertCircle className="h-3.5 w-3.5 text-destructive" />}
                        {!busy && it.status !== "done" && (
                          <button
                            type="button"
                            data-testid={`upload-remove-file-${it.file.name}`}
                            onClick={() => removeItem(it.id)}
                            className="text-muted-foreground hover:text-slate-200"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    {it.fileVersion && (
                      <div className="mt-1 font-mono text-[10px] text-primary">
                        Embedded file version: {it.fileVersion}
                      </div>
                    )}
                    {it.checkingVersion && (
                      <div className="mt-1 font-mono text-[10px] text-muted-foreground">
                        Reading embedded file version…
                      </div>
                    )}
                    {(it.status === "uploading" || it.status === "done") && (
                      <div className="mt-2 flex items-center gap-2">
                        <Progress data-testid={`upload-file-progress-${it.file.name}`} value={it.progress} className="h-1.5" />
                        <span className="w-9 text-right font-mono text-[10px] text-muted-foreground">{it.progress}%</span>
                      </div>
                    )}
                    {it.status === "error" && (
                      <div data-testid="upload-error" className="mt-1 font-mono text-[10px] text-destructive">{it.error || "Upload failed"}</div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <Button
            data-testid="upload-submit-button"
            onClick={submit}
            disabled={
              busy ||
              items.length === 0 ||
              items.some((item) => item.checkingVersion) ||
              Boolean(duplicateExecutable)
            }
            className="w-full gap-2 bg-primary font-mono text-xs font-semibold text-primary-foreground hover:bg-primary/90 active:scale-[0.98]"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <UploadCloud className="h-4 w-4" />}
            {busy ? "UPLOADING…" : "UPLOAD"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};



