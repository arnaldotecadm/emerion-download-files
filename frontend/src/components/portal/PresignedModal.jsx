import { useEffect, useState } from "react";
import { Copy, ExternalLink, Check } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

export const PresignedModal = ({ open, onOpenChange, link }) => {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (open && link) setCopied(false);
  }, [open, link]);

  if (!link) return null;

  const copy = async () => {
    await navigator.clipboard.writeText(link.url);
    setCopied(true);
    toast.success("Download link copied to clipboard");
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="presigned-link-modal"
        className="border-border bg-popover/95 backdrop-blur-xl sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-mono text-lg text-slate-50">
            Public Download Link
          </DialogTitle>
          <DialogDescription className="font-sans text-xs text-muted-foreground">
            Public AWS S3 URL for{" "}
            <span className="font-mono text-slate-200">{link.name}</span>. The download has started
            automatically.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-background/50 p-3">
            <div className="mb-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
              Public URL
            </div>
            <div className="max-h-16 overflow-y-auto break-all font-mono text-[11px] text-slate-300">
              {link.url}
            </div>
          </div>

          <div className="flex gap-2">
            <Button
              data-testid="copy-presigned-url-button"
              onClick={copy}
              variant="outline"
              className="flex-1 gap-2 border-border bg-secondary/40 font-mono text-xs text-slate-200 hover:bg-secondary active:scale-[0.98]"
            >
              {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
              {copied ? "Copied" : "Copy Link"}
            </Button>
            <Button
              data-testid="open-presigned-url-button"
              onClick={() => window.open(link.url, "_blank", "noopener")}
              className="flex-1 gap-2 bg-primary font-mono text-xs font-semibold text-primary-foreground hover:bg-primary/90 active:scale-[0.98]"
            >
              <ExternalLink className="h-4 w-4" />
              Open / Download
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
