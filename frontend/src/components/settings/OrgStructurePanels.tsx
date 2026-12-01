"use client";

import React, { useState } from "react";
import {
  Briefcase,
  Building,
  Check,
  MapPin,
  MonitorSmartphone,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  ShieldOff,
  X,
} from "lucide-react";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { ApiError, apiFetch } from "@/lib/api";

export interface DepartmentItem {
  id: string;
  name: string;
  code: string | null;
  is_active: boolean;
}

export interface LocationItem {
  id: string;
  name: string;
  code: string | null;
  address: string | null;
  timezone: string | null;
  is_active: boolean;
}

export interface PositionItem {
  id: string;
  title: string;
  department_id: string | null;
  description: string | null;
  is_active: boolean;
}

export interface TerminalItem {
  id: string;
  name: string;
  device_identifier: string;
  location_name: string | null;
  is_active: boolean;
}

interface OrgStructurePanelsProps {
  departments: DepartmentItem[];
  locations: LocationItem[];
  positions: PositionItem[];
  terminals: TerminalItem[];
  onReload: () => Promise<void>;
  onError: (msg: string) => void;
  onNotice: (msg: string) => void;
  onNewTerminalToken: (token: string) => void;
}

export function OrgStructurePanels({
  departments,
  locations,
  positions,
  terminals,
  onReload,
  onError,
  onNotice,
  onNewTerminalToken,
}: OrgStructurePanelsProps) {
  // Department state
  const [deptName, setDeptName] = useState("");
  const [deptCode, setDeptCode] = useState("");
  const [editingDeptId, setEditingDeptId] = useState<string | null>(null);
  const [editDeptForm, setEditDeptForm] = useState({ name: "", code: "", is_active: true });

  // Location state
  const [locName, setLocName] = useState("");
  const [locCode, setLocCode] = useState("");
  const [locTz, setLocTz] = useState("");
  const [editingLocId, setEditingLocId] = useState<string | null>(null);
  const [editLocForm, setEditLocForm] = useState({
    name: "",
    code: "",
    address: "",
    timezone: "",
    is_active: true,
  });

  // Position state
  const [posTitle, setPosTitle] = useState("");
  const [posDeptId, setPosDeptId] = useState("");
  const [editingPosId, setEditingPosId] = useState<string | null>(null);
  const [editPosForm, setEditPosForm] = useState({
    title: "",
    department_id: "",
    is_active: true,
  });

  // Terminal state
  const [termName, setTermName] = useState("");
  const [termDevice, setTermDevice] = useState("");
  const [termLocation, setTermLocation] = useState("");

  const deptMap = new Map(departments.map((d) => [d.id, d.name]));

  const handleAddDept = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch("/organizations/departments", {
        method: "POST",
        body: JSON.stringify({ name: deptName, code: deptCode || null }),
      });
      setDeptName("");
      setDeptCode("");
      onNotice("Department added.");
      await onReload();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Failed to add department");
    }
  };

  const handleSaveDept = async (id: string) => {
    try {
      await apiFetch(`/organizations/departments/${id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: editDeptForm.name,
          code: editDeptForm.code || null,
          is_active: editDeptForm.is_active,
        }),
      });
      setEditingDeptId(null);
      onNotice("Department updated.");
      await onReload();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Failed to update department");
    }
  };

  const handleAddLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch("/organizations/locations", {
        method: "POST",
        body: JSON.stringify({
          name: locName,
          code: locCode || null,
          timezone: locTz || null,
        }),
      });
      setLocName("");
      setLocCode("");
      setLocTz("");
      onNotice("Location added.");
      await onReload();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Failed to add location");
    }
  };

  const handleSaveLocation = async (id: string) => {
    try {
      await apiFetch(`/organizations/locations/${id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: editLocForm.name,
          code: editLocForm.code || null,
          address: editLocForm.address || null,
          timezone: editLocForm.timezone || null,
          is_active: editLocForm.is_active,
        }),
      });
      setEditingLocId(null);
      onNotice("Location updated.");
      await onReload();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Failed to update location");
    }
  };

  const handleAddPosition = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch("/organizations/positions", {
        method: "POST",
        body: JSON.stringify({
          title: posTitle,
          department_id: posDeptId || null,
        }),
      });
      setPosTitle("");
      setPosDeptId("");
      onNotice("Position added.");
      await onReload();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Failed to add position");
    }
  };

  const handleSavePosition = async (id: string) => {
    try {
      await apiFetch(`/organizations/positions/${id}`, {
        method: "PATCH",
        body: JSON.stringify({
          title: editPosForm.title,
          department_id: editPosForm.department_id || null,
          is_active: editPosForm.is_active,
        }),
      });
      setEditingPosId(null);
      onNotice("Position updated.");
      await onReload();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Failed to update position");
    }
  };

  const handleAddTerminal = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<TerminalItem & { terminal_token: string }>("/terminals", {
        method: "POST",
        body: JSON.stringify({
          name: termName,
          device_identifier: termDevice,
          location_id: termLocation || null,
        }),
      });
      onNewTerminalToken(res.terminal_token);
      setTermName("");
      setTermDevice("");
      setTermLocation("");
      onNotice("Terminal registered.");
      await onReload();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Failed to register terminal");
    }
  };

  const handleToggleTerminal = async (term: TerminalItem) => {
    try {
      await apiFetch(`/terminals/${term.id}/toggle`, { method: "PATCH" });
      onNotice(
        `Terminal '${term.name}' ${term.is_active ? "deactivated" : "activated"}.`
      );
      await onReload();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Failed to update terminal status");
    }
  };

  const handleRevokeTerminal = async (term: TerminalItem) => {
    try {
      await apiFetch(`/terminals/${term.id}/revoke`, { method: "POST" });
      onNotice(`Terminal '${term.name}' permanently revoked.`);
      await onReload();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Failed to revoke terminal");
    }
  };

  const handleRotateTerminalToken = async (term: TerminalItem) => {
    try {
      const res = await apiFetch<TerminalItem & { terminal_token: string }>(
        `/terminals/${term.id}/rotate-token`,
        { method: "POST" }
      );
      onNewTerminalToken(res.terminal_token);
      onNotice(`New terminal token generated for '${term.name}'.`);
      await onReload();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Failed to rotate terminal token");
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid lg:grid-cols-2 gap-6">
        {/* Departments */}
        <div className="bg-white rounded-lg border border-[#D5CDBD] p-5">
          <h2 className="text-sm font-semibold text-[#0F3D3E] mb-3 flex items-center gap-2">
            <Building className="w-4 h-4" /> Departments
          </h2>
          <form onSubmit={handleAddDept} className="grid grid-cols-12 gap-2 mb-4">
            <input
              required
              placeholder="Department name *"
              value={deptName}
              onChange={(e) => setDeptName(e.target.value)}
              className="col-span-6 px-3 py-2 text-sm rounded border border-[#D5CDBD]"
            />
            <input
              placeholder="Code"
              value={deptCode}
              onChange={(e) => setDeptCode(e.target.value)}
              className="col-span-4 px-3 py-2 text-sm rounded border border-[#D5CDBD]"
            />
            <button
              type="submit"
              aria-label="Add Department"
              className="col-span-2 flex items-center justify-center rounded bg-[#FFD400] text-[#0F3D3E] text-sm font-semibold hover:bg-[#E6BF00]"
            >
              <Plus className="w-4 h-4" />
            </button>
          </form>
          <ul className="divide-y divide-[#EAE5DC] text-sm">
            {departments.map((d) => (
              <li key={d.id} className="py-2.5">
                {editingDeptId === d.id ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      value={editDeptForm.name}
                      onChange={(e) =>
                        setEditDeptForm({ ...editDeptForm, name: e.target.value })
                      }
                      className="flex-1 min-w-[140px] px-2.5 py-1 text-xs rounded border border-[#D5CDBD]"
                    />
                    <input
                      value={editDeptForm.code}
                      placeholder="Code"
                      onChange={(e) =>
                        setEditDeptForm({ ...editDeptForm, code: e.target.value })
                      }
                      className="w-20 px-2.5 py-1 text-xs rounded border border-[#D5CDBD]"
                    />
                    <label className="inline-flex items-center gap-1 text-xs">
                      <input
                        type="checkbox"
                        checked={editDeptForm.is_active}
                        onChange={(e) =>
                          setEditDeptForm({ ...editDeptForm, is_active: e.target.checked })
                        }
                      />
                      Active
                    </label>
                    <button
                      type="button"
                      onClick={() => handleSaveDept(d.id)}
                      className="p-1.5 rounded bg-[#0F3D3E] text-white"
                      title="Save"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingDeptId(null)}
                      className="p-1.5 rounded border border-[#D5CDBD]"
                      title="Cancel"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="font-medium text-[#0F3D3E]">{d.name}</span>
                      {d.code && (
                        <span className="ml-2 text-xs font-mono text-[#546A6B]">
                          [{d.code}]
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusBadge status={d.is_active ? "active" : "inactive"} />
                      <button
                        type="button"
                        onClick={() => {
                          setEditingDeptId(d.id);
                          setEditDeptForm({
                            name: d.name,
                            code: d.code || "",
                            is_active: d.is_active,
                          });
                        }}
                        className="p-1 rounded hover:bg-[#F4F1EA] text-[#546A6B]"
                        title="Edit department"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>

        {/* Locations */}
        <div className="bg-white rounded-lg border border-[#D5CDBD] p-5">
          <h2 className="text-sm font-semibold text-[#0F3D3E] mb-3 flex items-center gap-2">
            <MapPin className="w-4 h-4" /> Locations / Branches
          </h2>
          <form onSubmit={handleAddLocation} className="grid grid-cols-12 gap-2 mb-4">
            <input
              required
              placeholder="Location name *"
              value={locName}
              onChange={(e) => setLocName(e.target.value)}
              className="col-span-5 px-3 py-2 text-sm rounded border border-[#D5CDBD]"
            />
            <input
              placeholder="Code"
              value={locCode}
              onChange={(e) => setLocCode(e.target.value)}
              className="col-span-2 px-2.5 py-2 text-sm rounded border border-[#D5CDBD]"
            />
            <input
              placeholder="Timezone (optional)"
              value={locTz}
              onChange={(e) => setLocTz(e.target.value)}
              className="col-span-3 px-2.5 py-2 text-sm rounded border border-[#D5CDBD]"
            />
            <button
              type="submit"
              aria-label="Add Location"
              className="col-span-2 flex items-center justify-center rounded bg-[#FFD400] text-[#0F3D3E] text-sm font-semibold hover:bg-[#E6BF00]"
            >
              <Plus className="w-4 h-4" />
            </button>
          </form>
          <ul className="divide-y divide-[#EAE5DC] text-sm">
            {locations.map((l) => (
              <li key={l.id} className="py-2.5">
                {editingLocId === l.id ? (
                  <div className="space-y-2">
                    <div className="flex flex-wrap gap-2">
                      <input
                        value={editLocForm.name}
                        placeholder="Name"
                        onChange={(e) =>
                          setEditLocForm({ ...editLocForm, name: e.target.value })
                        }
                        className="flex-1 min-w-[120px] px-2.5 py-1 text-xs rounded border border-[#D5CDBD]"
                      />
                      <input
                        value={editLocForm.code}
                        placeholder="Code"
                        onChange={(e) =>
                          setEditLocForm({ ...editLocForm, code: e.target.value })
                        }
                        className="w-20 px-2.5 py-1 text-xs rounded border border-[#D5CDBD]"
                      />
                      <input
                        value={editLocForm.timezone}
                        placeholder="Timezone"
                        onChange={(e) =>
                          setEditLocForm({ ...editLocForm, timezone: e.target.value })
                        }
                        className="w-36 px-2.5 py-1 text-xs rounded border border-[#D5CDBD]"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        value={editLocForm.address}
                        placeholder="Address"
                        onChange={(e) =>
                          setEditLocForm({ ...editLocForm, address: e.target.value })
                        }
                        className="flex-1 px-2.5 py-1 text-xs rounded border border-[#D5CDBD]"
                      />
                      <label className="inline-flex items-center gap-1 text-xs">
                        <input
                          type="checkbox"
                          checked={editLocForm.is_active}
                          onChange={(e) =>
                            setEditLocForm({ ...editLocForm, is_active: e.target.checked })
                          }
                        />
                        Active
                      </label>
                      <button
                        type="button"
                        onClick={() => handleSaveLocation(l.id)}
                        className="p-1.5 rounded bg-[#0F3D3E] text-white"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingLocId(null)}
                        className="p-1.5 rounded border border-[#D5CDBD]"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="font-medium text-[#0F3D3E]">{l.name}</span>
                      {l.code && (
                        <span className="ml-2 text-xs font-mono text-[#546A6B]">
                          [{l.code}]
                        </span>
                      )}
                      {l.timezone && (
                        <span className="ml-2 text-xs text-[#546A6B]">({l.timezone})</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusBadge status={l.is_active ? "active" : "inactive"} />
                      <button
                        type="button"
                        onClick={() => {
                          setEditingLocId(l.id);
                          setEditLocForm({
                            name: l.name,
                            code: l.code || "",
                            address: l.address || "",
                            timezone: l.timezone || "",
                            is_active: l.is_active,
                          });
                        }}
                        className="p-1 rounded hover:bg-[#F4F1EA] text-[#546A6B]"
                        title="Edit location"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      </div>

      {/* Positions */}
      <div className="bg-white rounded-lg border border-[#D5CDBD] p-5">
        <h2 className="text-sm font-semibold text-[#0F3D3E] mb-3 flex items-center gap-2">
          <Briefcase className="w-4 h-4" /> Positions & Job Titles
        </h2>
        <form onSubmit={handleAddPosition} className="grid sm:grid-cols-12 gap-2 mb-4">
          <input
            required
            placeholder="Position title (e.g. Front Desk Receptionist)"
            value={posTitle}
            onChange={(e) => setPosTitle(e.target.value)}
            className="sm:col-span-6 px-3 py-2 text-sm rounded border border-[#D5CDBD]"
          />
          <select
            value={posDeptId}
            onChange={(e) => setPosDeptId(e.target.value)}
            className="sm:col-span-4 px-3 py-2 text-sm rounded border border-[#D5CDBD]"
          >
            <option value="">All / No Specific Department</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
          <button
            type="submit"
            className="sm:col-span-2 px-3 py-2 rounded bg-[#FFD400] text-[#0F3D3E] text-sm font-semibold hover:bg-[#E6BF00]"
          >
            Add
          </button>
        </form>
        <ul className="divide-y divide-[#EAE5DC] text-sm">
          {positions.length === 0 ? (
            <li className="py-3 text-xs text-[#546A6B]">No positions configured yet.</li>
          ) : (
            positions.map((p) => (
              <li key={p.id} className="py-2.5">
                {editingPosId === p.id ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      value={editPosForm.title}
                      onChange={(e) =>
                        setEditPosForm({ ...editPosForm, title: e.target.value })
                      }
                      className="flex-1 min-w-[160px] px-2.5 py-1 text-xs rounded border border-[#D5CDBD]"
                    />
                    <select
                      value={editPosForm.department_id}
                      onChange={(e) =>
                        setEditPosForm({ ...editPosForm, department_id: e.target.value })
                      }
                      className="px-2.5 py-1 text-xs rounded border border-[#D5CDBD]"
                    >
                      <option value="">No Department</option>
                      {departments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                    <label className="inline-flex items-center gap-1 text-xs">
                      <input
                        type="checkbox"
                        checked={editPosForm.is_active}
                        onChange={(e) =>
                          setEditPosForm({ ...editPosForm, is_active: e.target.checked })
                        }
                      />
                      Active
                    </label>
                    <button
                      type="button"
                      onClick={() => handleSavePosition(p.id)}
                      className="p-1.5 rounded bg-[#0F3D3E] text-white"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingPosId(null)}
                      className="p-1.5 rounded border border-[#D5CDBD]"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="font-medium text-[#0F3D3E]">{p.title}</span>
                      {p.department_id && deptMap.get(p.department_id) && (
                        <span className="ml-2 text-xs text-[#546A6B]">
                          ({deptMap.get(p.department_id)})
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusBadge status={p.is_active ? "active" : "inactive"} />
                      <button
                        type="button"
                        onClick={() => {
                          setEditingPosId(p.id);
                          setEditPosForm({
                            title: p.title,
                            department_id: p.department_id || "",
                            is_active: p.is_active,
                          });
                        }}
                        className="p-1 rounded hover:bg-[#F4F1EA] text-[#546A6B]"
                        title="Edit position"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))
          )}
        </ul>
      </div>

      {/* Attendance Terminals */}
      <div className="bg-white rounded-lg border border-[#D5CDBD] p-5">
        <h2 className="text-sm font-semibold text-[#0F3D3E] mb-3 flex items-center gap-2">
          <MonitorSmartphone className="w-4 h-4" /> Attendance Terminals
        </h2>
        <form onSubmit={handleAddTerminal} className="grid sm:grid-cols-4 gap-3 mb-4">
          <input
            required
            placeholder="Terminal Name (e.g. Lobby Tablet)"
            value={termName}
            onChange={(e) => setTermName(e.target.value)}
            className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
          />
          <input
            required
            placeholder="Device ID (e.g. LOBBY-01)"
            value={termDevice}
            onChange={(e) => setTermDevice(e.target.value)}
            className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
          />
          <select
            value={termLocation}
            onChange={(e) => setTermLocation(e.target.value)}
            className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
          >
            <option value="">Default Location</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
          <button
            type="submit"
            className="px-4 py-2 rounded bg-[#0F3D3E] text-white text-sm font-semibold"
          >
            Register Terminal
          </button>
        </form>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[#F4F1EA] text-xs uppercase text-[#0F3D3E]">
              <tr>
                <th className="text-left px-4 py-2">Name</th>
                <th className="text-left px-4 py-2">Device ID</th>
                <th className="text-left px-4 py-2">Location</th>
                <th className="text-left px-4 py-2">Status</th>
                <th className="text-right px-4 py-2">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EAE5DC]">
              {terminals.map((t) => (
                <tr key={t.id}>
                  <td className="px-4 py-2.5 font-medium">{t.name}</td>
                  <td className="px-4 py-2.5 font-mono text-xs">{t.device_identifier}</td>
                  <td className="px-4 py-2.5">{t.location_name || "Default"}</td>
                  <td className="px-4 py-2.5">
                    <StatusBadge status={t.is_active ? "active" : "inactive"} />
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <div className="inline-flex flex-wrap justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleToggleTerminal(t)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#C9C0B1] text-xs font-medium hover:bg-[#F4F1EA]"
                      >
                        <Power className="w-3.5 h-3.5" />
                        {t.is_active ? "Deactivate" : "Activate"}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRotateTerminalToken(t)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#C9C0B1] text-xs font-medium hover:bg-[#F4F1EA]"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Rotate Token
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRevokeTerminal(t)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-200 text-red-700 text-xs font-medium hover:bg-red-50"
                      >
                        <ShieldOff className="w-3.5 h-3.5" />
                        Revoke
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
