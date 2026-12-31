import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { formatCurrency, formatDateGC } from '@/lib/utils'
import { FileUpload } from '@/components/shared/FileUpload'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { useStaff } from '@/hooks/useLookups'
import type { Vehicle, VehicleStatus, TransportationRequest } from '@/types/database'
import { ChevronLeft, BookOpen, BookX, History, ArrowRight, Car, Truck, Bike, Camera, Fuel, Pencil, UserCircle2, Archive } from 'lucide-react'

const STATUS_META: Record<VehicleStatus, { label: string; cls: string }> = {
  available:   { label: 'Available',   cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' },
  on_job:      { label: 'On Job',      cls: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300' },
  maintenance: { label: 'Maintenance', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300' },
  offline:     { label: 'Offline',     cls: 'bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-400' },
}

type JobRow = Pick<TransportationRequest,
  'id' | 'request_name' | 'job_status' | 'job_type' | 'dropoff_location_text' | 'pickup_location_text' | 'created_at' | 'priority'>

import { VehicleEnergyGauge } from '@/components/fleet/VehicleEnergyGauge'
import { VehiclePapers } from '@/components/fleet/VehiclePapers'
import { VehicleRentalCard } from '@/components/fleet/VehicleRentalCard'
import { useVehicleRentals } from '@/lib/vehicleRental'
import { VehicleRunningCosts } from '@/components/fleet/VehicleRunningCosts'
import { VehicleConditionLog } from '@/components/fleet/VehicleConditionLog'
import { VehicleHomeLog } from '@/components/fleet/VehicleHomeLog'
import { DriverFuelCard } from '@/components/fleet/FuelEstimate'
import { useMyStaffId } from '@/hooks/useMyStaff'
import { Panel } from '@/components/record/Record'
import { useOdometerPoints } from '@/hooks/useOdometerPoints'
import { estimateFuel } from '@/lib/fuelEstimate'
import { DriverBadge, PaperSticker } from '@/components/fleet/VehiclePhotoBits'
import { worstPaper, type FleetPaper } from '@/lib/fleet'

function vehicleIcon(type: Vehicle['vehicle_type']) {
  if (type === 'motorbike') return <Bike className="h-16 w-16" />
  if (type === 'truck') return <Truck className="h-16 w-16" />
  return <Car className="h-16 w-16" />
}

export default function VehicleDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { role, profile } = useAuth()
  const { toast } = useToast()
  const qc = useQueryClient()
  const canManage = role === 'admin' || role === 'executive' || role === 'logistics_officer' || !!profile?.is_logistics_officer
  const [editingPhoto, setEditingPhoto] = useState(false)
  const [editingTank, setEditingTank] = useState(false)
  const [tankInput, setTankInput] = useState('')
  const [showFuelPanel, setShowFuelPanel] = useState(false)
  const [fuelMode, setFuelMode] = useState<'custom' | null>(null)
  const [customLiters, setCustomLiters] = useState('')

  const { data: vehicle, isLoading, error } = useQuery({
    queryKey: ['vehicle', id],
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from('vehicles').select('*').eq('id', id!).single()
      if (error) throw error
      return data as Vehicle
    },
  })

  const { data: linkedFixedAsset } = useQuery({
    queryKey: ['vehicle-fixed-asset', vehicle?.fixed_asset_id],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_fixed_asset_current').select('asset_code, current_book_value').eq('id', vehicle!.fixed_asset_id!).maybeSingle()
      if (error) throw error
      return data as { asset_code: string; current_book_value: number } | null
    },
    enabled: !!vehicle?.fixed_asset_id,
  })

  const { data: jobs = [] } = useQuery({
    queryKey: ['vehicle-jobs', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('transportation_requests')
        .select('id, request_name, job_status, job_type, dropoff_location_text, pickup_location_text, created_at, priority')
        .eq('vehicle_id', id!)
        .order('created_at', { ascending: false })
        .limit(100)
      if (error) throw error
      return data as JobRow[]
    },
    enabled: !!id,
  })

  async function setStatus(status: VehicleStatus) {
    const { error } = await supabase.from('vehicles').update({ status }).eq('id', id!)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['vehicle', id] })
    qc.invalidateQueries({ queryKey: ['vehicles'] })
    toast('Vehicle status updated', 'success')
  }

  async function setImage(url: string) {
    const { error } = await supabase.from('vehicles').update({ image_url: url }).eq('id', id!)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['vehicle', id] })
    qc.invalidateQueries({ queryKey: ['vehicles'] })
    toast('Photo updated', 'success')
    setEditingPhoto(false)
  }

  const { data: allStaff = [] } = useStaff()
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const driverOptions = (allStaff as any[]).filter(s => s.role === 'Driver').map(s => ({ id: s.id, employee_name: s.employee_name, photo_url: (s.photo_url ?? null) as string | null }))
  /* eslint-enable @typescript-eslint/no-explicit-any */

  // Same cache as the fleet board; this vehicle's papers and its driver's licence
  const { data: allPapers = [] } = useQuery({
    queryKey: ['fleet-papers'],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_fleet_papers').select('*')
      if (error) throw error
      return (data ?? []) as FleetPaper[]
    },
    retry: false,
  })

  const { data: allOdoPoints = [] } = useOdometerPoints(id ? [id] : [])
  const odoPoints = allOdoPoints.filter(p => p.vehicle_id === id)
  const { data: myStaff } = useMyStaffId()
  const seesRental = canManage || role === 'finance' || role === 'operations_manager'
  const { data: rentals = [] } = useVehicleRentals(id ?? null, !!id && seesRental)
  const rented = rentals.some(r => !r.returned_on)
  const staffNameById = new Map((allStaff as { id: string; employee_name: string }[]).map(s => [s.id, s.employee_name]))

  async function setDriver(driverId: string | null) {
    const { error } = await supabase.from('vehicles').update({ assigned_driver_id: driverId }).eq('id', id!)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['vehicle', id] })
    qc.invalidateQueries({ queryKey: ['vehicles'] })
    toast(driverId ? 'Driver assigned' : 'Driver unassigned', 'success')
  }

  async function saveTank() {
    const liters = parseFloat(tankInput)
    if (!tankInput || Number.isNaN(liters) || liters <= 0) { toast('Enter a valid tank capacity', 'error'); return }
    const { error } = await supabase.from('vehicles').update({ fuel_tank_liters: liters }).eq('id', id!)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['vehicle', id] })
    qc.invalidateQueries({ queryKey: ['vehicles'] })
    toast('Tank capacity saved', 'success')
    setEditingTank(false)
  }

  function requestFuel(liters: number) {
    navigate(`/expenses/fuel/new?vehicle_id=${id}&fuel_liters=${liters}`)
  }

  if (isLoading) return <div className="py-16 text-center text-sm text-slate-400">Loading…</div>
  if (error) {
    return (
      <div className="py-16 text-center">
        <p className="text-sm font-medium text-red-500">Couldn't load this vehicle</p>
        <p className="mt-1 text-xs text-slate-400">{(error as { message?: string }).message ?? String(error)}</p>
        <Link to="/logistics" className="mt-4 inline-block text-sm text-brand hover:underline">Back to Fleet</Link>
      </div>
    )
  }
  if (!vehicle) return <div className="py-16 text-center text-sm text-slate-400">Vehicle not found.</div>

  const meta = STATUS_META[vehicle.status]
  const fuelGuess = estimateFuel(odoPoints, vehicle)
  const ownDriverView = !!myStaff?.id && myStaff.id === vehicle.assigned_driver_id && role !== 'admin' && role !== 'executive'
  const driver = driverOptions.find(d => d.id === vehicle.assigned_driver_id) ?? null
  const driverName = driver?.employee_name ?? null
  const driverPhoto = driver?.photo_url ?? null
  const myPapers = allPapers.filter(p => p.vehicle_id === vehicle.id || (!!vehicle.assigned_driver_id && p.staff_id === vehicle.assigned_driver_id))
  const sticker = worstPaper(myPapers)
  const stickerExtra = sticker ? myPapers.filter(p => p.state === 'expired' || p.state === 'due').length - 1 : 0

  return (
    <div className="space-y-5">
      <Link to="/logistics" className="flex w-fit items-center gap-1 text-sm text-slate-500 hover:text-slate-700 dark:hover:text-slate-300">
        <ChevronLeft className="h-4 w-4" /> Back to Fleet
      </Link>

      {/* Hero: vehicle photo */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-5">
        <div className="lg:col-span-3 relative overflow-hidden rounded-2xl border dark:border-slate-700 bg-gradient-to-br from-slate-100 to-slate-200 dark:from-slate-900/70 dark:to-slate-900"
          style={{ minHeight: 300 }}>
          {vehicle.image_url ? (
            <>
              {/* Blurred copy fills the frame, so the whole vehicle shows whatever the photo's shape */}
              <img src={vehicle.image_url} alt="" aria-hidden="true"
                className="absolute -inset-10 h-[calc(100%+5rem)] w-[calc(100%+5rem)] max-w-none object-cover opacity-80 blur-2xl" />
              <div className="absolute inset-0 bg-black/10" />
              <img src={vehicle.image_url} alt={vehicle.name} className="absolute inset-0 h-full w-full object-contain drop-shadow-xl" />
            </>
          ) : (
            <div className="absolute inset-0 flex items-center justify-center text-slate-400 dark:text-slate-600">{vehicleIcon(vehicle.vehicle_type)}</div>
          )}
          {sticker && <PaperSticker paper={sticker} extra={stickerExtra} className="absolute left-4 top-4 text-xs" />}
          {canManage && (
            <button
              type="button"
              onClick={() => setEditingPhoto(v => !v)}
              className="absolute top-3 right-3 flex items-center gap-1.5 rounded-full bg-black/40 px-3 py-1.5 text-xs font-medium text-white hover:bg-black/60"
            >
              <Camera className="h-3.5 w-3.5" /> {vehicle.image_url ? 'Change photo' : 'Add photo'}
            </button>
          )}
          {!editingPhoto && (
            <div className="absolute bottom-3 left-3 flex items-center gap-2 rounded-full bg-black/55 py-1 pl-1 pr-3 text-xs font-medium text-white backdrop-blur">
              <DriverBadge name={driverName} photoUrl={driverPhoto} size={32} className="!border-2" />
              {driverName ? <span>{driverName} · dedicated driver</span> : <span className="text-white/80">No dedicated driver</span>}
            </div>
          )}
          {editingPhoto && (
            <div className="absolute inset-x-3 bottom-3 rounded-lg bg-black/60 backdrop-blur px-3 py-3">
              <FileUpload
                bucket="documents"
                folder="vehicle-photos"
                fileUrl={null}
                fileName={null}
                accept="image/*"
                label="Upload photo"
                onUpload={setImage}
                onClear={() => {}}
              />
            </div>
          )}
        </div>

        <div className="lg:col-span-2 rounded-2xl border dark:border-slate-700 bg-white dark:bg-slate-800 p-5 shadow-sm space-y-4">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">{vehicle.name}</h1>
              <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${meta.cls}`}>{meta.label}</span>
              {rented && <span className="rounded-full bg-violet-100 px-2.5 py-0.5 text-[11px] font-semibold text-violet-700 dark:bg-violet-900/30 dark:text-violet-300">Rented</span>}
            </div>
            <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400 capitalize">
              {vehicle.vehicle_type}{vehicle.plate_number ? ` · ${vehicle.plate_number}` : ''}
            </p>
          </div>

          <p className="flex items-center gap-1.5 text-xs font-medium">
            {vehicle.recognized_in_books
              ? <><BookOpen className="h-3.5 w-3.5 text-emerald-500" /><span className="text-emerald-600 dark:text-emerald-400">On the books (PPE)</span></>
              : <><BookX className="h-3.5 w-3.5 text-slate-400" /><span className="text-slate-400">Off-books</span></>}
          </p>

          {vehicle.fixed_asset_id ? (
            <Link to="/finance/fixed-assets" className="flex items-center gap-1.5 text-xs font-medium text-brand hover:underline w-fit">
              <Archive className="h-3.5 w-3.5" />
              {linkedFixedAsset ? `Registered as ${linkedFixedAsset.asset_code} · ${formatCurrency(linkedFixedAsset.current_book_value)} book value` : 'Registered on the fixed asset register'}
            </Link>
          ) : canManage && !rented && (
            <Link to="/finance/fixed-assets/new" className="flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-brand w-fit">
              <Archive className="h-3.5 w-3.5" /> Not on the fixed asset register — register for depreciation
            </Link>
          )}

          {vehicle.purpose_notes && (
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">Purpose</p>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">{vehicle.purpose_notes}</p>
            </div>
          )}

          {canManage && (
            <div>
              <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400">Set status</label>
              <select
                value={vehicle.status}
                onChange={e => setStatus(e.target.value as VehicleStatus)}
                className="w-full rounded-md border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100"
              >
                <option value="available">Available</option>
                <option value="on_job">On Job</option>
                <option value="maintenance">Maintenance</option>
                <option value="offline">Offline</option>
              </select>
            </div>
          )}

          {/* Fuel / charge gauge — driver-logged readings */}
          <VehicleEnergyGauge
            vehicleId={vehicle.id}
            energyType={vehicle.energy_type}
            fuelTankLiters={vehicle.fuel_tank_liters}
            canLog={canManage}
          />

          {/* Dedicated driver — how the fleet actually operates, not a
              per-job assignment (that's the transport request form) */}
          <div>
            <p className="mb-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <UserCircle2 className="h-3 w-3" /> Dedicated Driver
            </p>
            {canManage ? (
              <select
                value={vehicle.assigned_driver_id ?? ''}
                onChange={e => setDriver(e.target.value || null)}
                className="w-full rounded-md border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100"
              >
                <option value="">No dedicated driver</option>
                {driverOptions.map(d => <option key={d.id} value={d.id}>{d.employee_name}</option>)}
              </select>
            ) : (
              <p className="text-sm text-slate-600 dark:text-slate-300">
                {driverOptions.find(d => d.id === vehicle.assigned_driver_id)?.employee_name ?? 'No dedicated driver'}
              </p>
            )}
          </div>

          {/* Fuel tank capacity — fuel vehicles only (electric has no tank) */}
          {vehicle.energy_type === 'fuel' && (
          <div>
            <p className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Fuel Tank Capacity
              {canManage && !editingTank && (
                <button
                  onClick={() => { setEditingTank(true); setTankInput(vehicle.fuel_tank_liters != null ? String(vehicle.fuel_tank_liters) : '') }}
                  className="flex items-center gap-1 text-brand normal-case font-medium hover:underline"
                >
                  <Pencil className="h-3 w-3" /> {vehicle.fuel_tank_liters != null ? 'Edit' : 'Set'}
                </button>
              )}
            </p>
            {editingTank ? (
              <div className="flex gap-2">
                <input
                  type="number" min={0} step="any" autoFocus
                  value={tankInput} onChange={e => setTankInput(e.target.value)}
                  placeholder="e.g. 80"
                  className="flex-1 rounded-md border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100"
                />
                <button onClick={saveTank} className="rounded-md bg-brand px-3 py-2 text-xs font-medium text-white hover:bg-brand/90">Save</button>
                <button onClick={() => setEditingTank(false)} className="rounded-md border px-3 py-2 text-xs text-slate-500 dark:border-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-700">Cancel</button>
              </div>
            ) : (
              <p className="text-sm text-slate-600 dark:text-slate-300">
                {vehicle.fuel_tank_liters != null ? `${vehicle.fuel_tank_liters} L to fill completely` : 'Not set yet'}
              </p>
            )}
          </div>
          )}

          {/* Fuel request — fleet managers only, fuel vehicles only */}
          {canManage && vehicle.energy_type === 'fuel' && (
            <div className="border-t dark:border-slate-700 pt-4">
              {!showFuelPanel ? (
                <>
                  <button
                    onClick={() => setShowFuelPanel(true)}
                    disabled={vehicle.fuel_tank_liters == null}
                    className="flex w-full items-center justify-center gap-1.5 rounded-md bg-amber-500 px-4 py-2 text-sm font-medium text-white hover:bg-amber-600 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Fuel className="h-4 w-4" /> Request Fuel
                  </button>
                  {vehicle.fuel_tank_liters == null && (
                    <p className="mt-1.5 text-center text-[11px] text-slate-400">Set the tank capacity above first</p>
                  )}
                </>
              ) : (
                <div className="space-y-2.5 rounded-lg border dark:border-slate-700 bg-slate-50 dark:bg-slate-900/40 p-3">
                  <p className="text-xs font-medium text-slate-600 dark:text-slate-300">Fill the tank completely?</p>
                  <div className="flex gap-2">
                    <button
                      onClick={() => requestFuel(vehicle.fuel_tank_liters!)}
                      className="flex-1 rounded-md bg-brand px-3 py-2 text-xs font-medium text-white hover:bg-brand/90"
                    >
                      Yes — Full Tank ({vehicle.fuel_tank_liters} L)
                    </button>
                    <button
                      onClick={() => setFuelMode('custom')}
                      className={`flex-1 rounded-md border px-3 py-2 text-xs font-medium hover:bg-white dark:hover:bg-slate-800 ${fuelMode === 'custom' ? 'border-brand text-brand' : 'dark:border-slate-600 text-slate-600 dark:text-slate-300'}`}
                    >
                      No — Custom Amount
                    </button>
                  </div>
                  {fuelMode === 'custom' && (
                    <div className="flex gap-2 pt-1">
                      <input
                        type="number" min={0} step="any" max={vehicle.fuel_tank_liters ?? undefined} autoFocus
                        value={customLiters} onChange={e => setCustomLiters(e.target.value)}
                        placeholder={`Up to ${vehicle.fuel_tank_liters} L`}
                        className="flex-1 rounded-md border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100"
                      />
                      <button
                        onClick={() => customLiters && requestFuel(parseFloat(customLiters))}
                        disabled={!customLiters || Number.isNaN(parseFloat(customLiters)) || parseFloat(customLiters) <= 0}
                        className="rounded-md bg-brand px-3 py-2 text-xs font-medium text-white hover:bg-brand/90 disabled:opacity-50"
                      >
                        Continue
                      </button>
                    </div>
                  )}
                  <button
                    onClick={() => { setShowFuelPanel(false); setFuelMode(null); setCustomLiters('') }}
                    className="text-[11px] text-slate-400 hover:underline"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Maintenance / penalty — pre-linked to this vehicle rather
              than the blank forms under Fleet & Logistics */}
          {canManage && (
            <div className="border-t dark:border-slate-700 pt-4 flex gap-2">
              <Link
                to={`/fleet/maintenance/new?vehicle_id=${id}`}
                className="flex-1 flex items-center justify-center gap-1.5 rounded-md border dark:border-slate-600 px-3 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700"
              >
                Report Issue
              </Link>
              <Link
                to={`/fleet/penalties/new?vehicle_id=${id}`}
                className="flex-1 flex items-center justify-center gap-1.5 rounded-md border dark:border-slate-600 px-3 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700"
              >
                Record Penalty
              </Link>
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="space-y-5">
          {/* The vehicle's own driver gets the friendly version (as on My
              Trips), not the fleet manager's detail about their nights —
              unless they run the company. */}
          {ownDriverView ? (
            fuelGuess && <Panel title="Fuel" icon={Fuel}><DriverFuelCard estimate={fuelGuess} vehicleId={vehicle.id} /></Panel>
          ) : seesRental && (
            <VehicleHomeLog points={odoPoints} estimate={fuelGuess} isFuel={vehicle.energy_type === 'fuel'} tankLiters={vehicle.fuel_tank_liters}
              staffName={sid => (sid ? staffNameById.get(sid) ?? null : null)} />
          )}
          <VehiclePapers vehicleId={vehicle.id} driverStaffId={vehicle.assigned_driver_id} canManage={canManage}
            driverName={driverOptions.find(d => d.id === vehicle.assigned_driver_id)?.employee_name ?? null} />
        </div>
        <div className="space-y-5">
          {seesRental && <VehicleRentalCard vehicleId={vehicle.id} vehicleName={vehicle.name} ours={!!vehicle.fixed_asset_id} />}
          <VehicleRunningCosts vehicleId={vehicle.id} isFuel={vehicle.energy_type === 'fuel'} />
        </div>
      </div>

      <VehicleConditionLog vehicleId={vehicle.id} canManage={canManage} coverUrl={vehicle.image_url} onMakeCover={setImage} />

      {/* Recent engagements feed */}
      <div className="rounded-2xl border dark:border-slate-700 bg-white dark:bg-slate-800 shadow-sm overflow-hidden">
        <div className="flex items-center justify-between gap-2 border-b dark:border-slate-700 px-5 py-3.5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
            <History className="h-4 w-4 text-slate-400" /> Recent Engagements
          </h2>
          <span className="text-xs text-slate-400">{jobs.length} job{jobs.length === 1 ? '' : 's'}</span>
        </div>

        {jobs.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-400">No transport jobs have used this vehicle yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-700/40 border-b dark:border-slate-700 text-left">
                  <th className="px-5 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">Job</th>
                  <th className="px-4 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 hidden sm:table-cell">Route</th>
                  <th className="px-4 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 hidden md:table-cell">Type</th>
                  <th className="px-4 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">Status</th>
                  <th className="px-4 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 text-right">Date</th>
                  <th className="px-4 py-2.5 w-8"></th>
                </tr>
              </thead>
              <tbody className="divide-y dark:divide-slate-700">
                {jobs.map(j => (
                  <tr key={j.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-700/20 transition-colors">
                    <td className="px-5 py-3">
                      <p className="font-medium text-slate-700 dark:text-slate-200">{j.request_name ?? 'Untitled job'}</p>
                      {j.priority && j.priority !== 'normal' && (
                        <span className="text-[10px] font-semibold uppercase text-amber-600 dark:text-amber-400">{j.priority}</span>
                      )}
                    </td>
                    <td className="px-4 py-3 hidden sm:table-cell text-xs text-slate-500 dark:text-slate-400">
                      {j.pickup_location_text || '—'} → {j.dropoff_location_text || '—'}
                    </td>
                    <td className="px-4 py-3 hidden md:table-cell text-xs text-slate-500 dark:text-slate-400 capitalize">
                      {j.job_type?.replace('_', ' ') ?? '—'}
                    </td>
                    <td className="px-4 py-3"><StatusBadge status={j.job_status.replace('_', ' ')} /></td>
                    <td className="px-4 py-3 text-right text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">{formatDateGC(j.created_at)}</td>
                    <td className="px-4 py-3">
                      <Link to={`/transportation/${j.id}/edit`} className="text-slate-400 hover:text-brand" title="Open job">
                        <ArrowRight className="h-4 w-4" />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

    </div>
  )
}
