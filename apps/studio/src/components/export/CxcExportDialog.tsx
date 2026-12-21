import { useId, useMemo, useState } from "react";
import { Check, ClipboardCopy } from "lucide-react";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { buildCxcEditorExport, copyCxcExportToClipboard } from "../../lib/cxcEditorExport";
import type { MarkerConfig } from "../../types/script";

interface Props {
  t: (key: string) => string;
  content: string;
  markerConfigs?: MarkerConfig[];
  onClose: () => void;
}

export function CxcExportDialog({ t, content, markerConfigs = [], onClose }: Props) {
  const titleId = useId();
  const blankLinesId = useId();
  const [preserveBlankLines, setPreserveBlankLines] = useState(true);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "error">("idle");

  const exported = useMemo(
    () => buildCxcEditorExport(content, markerConfigs, { preserveBlankLines }),
    [content, markerConfigs, preserveBlankLines]
  );

  const handleCopy = async () => {
    setCopyStatus("idle");
    try {
      await copyCxcExportToClipboard(exported);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("error");
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-2xl">
        <DialogHeader>
          <DialogTitle id={titleId}>{t("cxcExport.title")}</DialogTitle>
          <DialogDescription>{t("cxcExport.description")}</DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <label htmlFor={blankLinesId} className="inline-flex cursor-pointer items-center gap-2 text-foreground">
              <input
                id={blankLinesId}
                type="checkbox"
                className="h-4 w-4 rounded border-input accent-primary"
                checked={preserveBlankLines}
                onChange={(event) => {
                  setPreserveBlankLines(event.target.checked);
                  setCopyStatus("idle");
                }}
              />
              <span>{t("cxcExport.preserveBlankLines")}</span>
            </label>
            <span className="text-xs text-muted-foreground">
              {t("cxcExport.supportedStyles")}
            </span>
          </div>

          <div
            aria-label={t("cxcExport.previewLabel")}
            className="max-h-[45dvh] overflow-y-auto rounded-md border border-border bg-background p-4 text-sm leading-relaxed text-foreground select-text [&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_hr]:my-3 [&_hr]:border-border [&_p]:my-1"
            dangerouslySetInnerHTML={{ __html: exported.html }}
          />

          {copyStatus === "copied" ? (
            <p role="status" className="text-sm text-emerald-600 dark:text-emerald-400">
              {t("cxcExport.copiedHint")}
            </p>
          ) : null}
          {copyStatus === "error" ? (
            <p role="alert" className="text-sm text-destructive">
              {t("cxcExport.copyError")}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("cxcExport.close")}
          </Button>
          <Button type="button" onClick={handleCopy} disabled={!exported.html.trim()}>
            {copyStatus === "copied" ? (
              <Check className="mr-1.5 h-4 w-4" />
            ) : (
              <ClipboardCopy className="mr-1.5 h-4 w-4" />
            )}
            {t(copyStatus === "copied" ? "cxcExport.copied" : "cxcExport.copyButton")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
