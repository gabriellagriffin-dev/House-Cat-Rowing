import { useState, useRef, useEffect } from "react";
import { useUser, useClerk } from "@clerk/react";
import { User, LogOut, ChevronDown, Users, Pencil, CheckCircle, ClipboardList } from "lucide-react";
import { Button } from "@/components/ui/button";
import { updateMe } from "@/lib/api";
import RowerProfileDialog from "./RowerProfileDialog";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

interface UserMenuProps {
  role: string;
  displayName: string;
  onProfileUpdate: (name: string, role: string) => void;
}

export default function UserMenu({ role, displayName, onProfileUpdate }: UserMenuProps) {
  const { user } = useUser();
  const { signOut } = useClerk();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(displayName);
  const [draftRole, setDraftRole] = useState(role);
  const [saving, setSaving] = useState(false);
  const [showRowerProfile, setShowRowerProfile] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => { setDraftName(displayName); setDraftRole(role); }, [displayName, role]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const label = displayName || user?.firstName || user?.emailAddresses?.[0]?.emailAddress?.split("@")[0] || "Me";
  const initials = label.slice(0, 2).toUpperCase();

  async function saveProfile() {
    setSaving(true);
    try {
      const updated = await updateMe({ displayName: draftName.trim(), role: draftRole });
      onProfileUpdate(updated.displayName, updated.role);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen(v => !v)}
        className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-muted/60 transition-colors text-sm"
      >
        <span className="h-7 w-7 rounded-full bg-sky-100 dark:bg-sky-900/40 text-sky-700 dark:text-sky-300 flex items-center justify-center text-xs font-bold shrink-0">
          {initials}
        </span>
        <span className="hidden sm:block font-medium text-foreground max-w-[120px] truncate">{label}</span>
        <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
      </button>

      {open && (
        <div className="absolute right-0 top-10 z-50 w-72 bg-card border border-border rounded-xl shadow-lg p-2">
          {!editing ? (
            <>
              <div className="px-3 py-3 border-b border-border/50 mb-1">
                <p className="font-semibold text-sm text-foreground truncate">{label}</p>
                <p className="text-xs text-muted-foreground truncate">{user?.emailAddresses?.[0]?.emailAddress ?? ""}</p>
                <span className={`mt-1.5 inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full ${
                  role === "coach"
                    ? "bg-purple-100 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300"
                    : "bg-sky-100 dark:bg-sky-900/30 text-sky-700 dark:text-sky-300"
                }`}>
                  {role === "coach" ? <Users className="h-3 w-3" /> : <User className="h-3 w-3" />}
                  {role === "coach" ? "Coach" : "Rower"}
                </span>
              </div>
              <button
                onClick={() => setEditing(true)}
                className="w-full flex items-center gap-2 px-3 py-2 text-sm rounded-lg hover:bg-muted/60 transition-colors text-foreground"
              >
                <Pencil className="h-4 w-4 text-muted-foreground" />
                Edit name & role
              </button>
              {role !== "coach" && (
                <button
                  onClick={() => { setOpen(false); setShowRowerProfile(true); }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-sm rounded-lg hover:bg-muted/60 transition-colors text-foreground"
                >
                  <ClipboardList className="h-4 w-4 text-muted-foreground" />
                  Rower profile
                </button>
              )}
              <button
                onClick={() => { setOpen(false); signOut({ redirectUrl: basePath || "/" }); }}
                className="w-full flex items-center gap-2 px-3 py-2 text-sm rounded-lg hover:bg-muted/60 transition-colors text-foreground"
              >
                <LogOut className="h-4 w-4 text-muted-foreground" />
                Sign out
              </button>
            </>
          ) : (
            <div className="px-3 py-3 space-y-3">
              <p className="text-sm font-semibold">Edit profile</p>
              <div>
                <label className="text-xs text-muted-foreground font-medium block mb-1">Display name</label>
                <input
                  autoFocus
                  value={draftName}
                  onChange={e => setDraftName(e.target.value)}
                  className="w-full text-sm border border-border rounded-lg px-3 py-1.5 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-sky-500/40"
                  placeholder="Your name"
                />
              </div>
              <div>
                <label className="text-xs text-muted-foreground font-medium block mb-1">Role</label>
                <div className="flex gap-2">
                  {(["rower", "coach"] as const).map(r => (
                    <button
                      key={r}
                      onClick={() => setDraftRole(r)}
                      className={`flex-1 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                        draftRole === r
                          ? "bg-sky-500 text-white border-sky-500"
                          : "bg-background border-border text-foreground hover:border-sky-400"
                      }`}
                    >
                      {r === "coach" ? "Coach" : "Rower"}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex gap-2 pt-1">
                <Button size="sm" className="flex-1 bg-sky-500 hover:bg-sky-600 text-white" onClick={saveProfile} disabled={saving}>
                  {saving ? "Saving…" : <><CheckCircle className="h-3.5 w-3.5 mr-1" /> Save</>}
                </Button>
                <Button size="sm" variant="outline" className="flex-1" onClick={() => setEditing(false)}>Cancel</Button>
              </div>
            </div>
          )}
        </div>
      )}
      {showRowerProfile && <RowerProfileDialog onClose={() => setShowRowerProfile(false)} />}
    </div>
  );
}
