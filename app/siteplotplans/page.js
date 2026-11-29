"use client";

import { useState, useEffect } from "react";
import Image from "next/image";
import withAuth from "../components/withAuth";
import { apiFetch } from "@/lib/clientApi";
import {
  LIFECYCLE_LABELS,
  OPERATIONAL_LABELS,
  PROGRESS_LABELS,
  displayLabel,
  formatWibDateTime,
} from "@/lib/permitDisplay";
import {
  AREA_HIERARCHY,
  getAreaList,
  getFacilitiesByArea,
  getDecksByFacility,
  getLayout,
  parseLocationFromPermit,
} from "@/lib/areaHierarchy";
import {
  ORF_FACILITIES,
  PLOT_WORK_TYPES,
  PLOT_STATUSES,
  getPlotWorkType,
  getPlotStatus,
  groupPlotPoints,
} from "@/lib/sitePlotMarkers";

const AREA_CONFIGS = AREA_HIERARCHY;
const MARKER_SHAPES = {
  square: "inset(0)",
  triangle: "polygon(50% 0, 100% 100%, 0 100%)",
  diamond: "polygon(50% 0, 100% 50%, 50% 100%, 0 50%)",
  hexagon: "polygon(25% 0, 75% 0, 100% 50%, 75% 100%, 25% 100%, 0 50%)",
  cross: "polygon(33% 0, 67% 0, 67% 33%, 100% 33%, 100% 67%, 67% 67%, 67% 100%, 33% 100%, 33% 67%, 0 67%, 0 33%, 33% 33%)",
};

function MarkerSymbol({ shape = "circle", color = "#4B5563" }) {
  return (
    <span
      aria-hidden="true"
      className="block h-full w-full"
      data-shape={shape}
      style={{ backgroundColor: color, clipPath: MARKER_SHAPES[shape], borderRadius: shape === "circle" ? "50%" : undefined }}
    />
  );
}

function SitePlotPlans() {
  const [selectedPointId, setSelectedPointId] = useState(null);
  const [selectedFilter, setSelectedFilter] = useState("all");
  const [selectedArea, setSelectedArea] = useState("ORF"); // ORF, WEST, EAST, FSO, LSB, ALL
  const [selectedFacility, setSelectedFacility] = useState("ALL");
  const [selectedDeck, setSelectedDeck] = useState("DEFAULT");
  const [expandedGroupKey, setExpandedGroupKey] = useState(null);
  const [selectedStatus, setSelectedStatus] = useState("all");
  const [plotPoints, setPlotPoints] = useState([]);
  const selectedPoint = plotPoints.find((point) => point.id === selectedPointId);
  const [loading, setLoading] = useState(true);

  const handleSelectArea = (areaId) => {
    setSelectedArea(areaId);
    setSelectedPointId(null);
    setExpandedGroupKey(null);

    const facilities = getFacilitiesByArea(areaId);
    const firstFac = ["ORF", "ALL"].includes(areaId) ? "ALL" : facilities[0]?.id || "DEFAULT";
    setSelectedFacility(firstFac);

    const decks = getDecksByFacility(areaId, firstFac);
    const firstDeck = decks[0]?.id || "DEFAULT";
    setSelectedDeck(firstDeck);
  };

  const handleSelectFacility = (facId) => {
    setSelectedFacility(facId);
    setSelectedPointId(null);
    setExpandedGroupKey(null);

    const decks = getDecksByFacility(selectedArea, facId);
    const firstDeck = decks[0]?.id || "DEFAULT";
    setSelectedDeck(firstDeck);
  };

  const handleSelectDeck = (deckId) => {
    setSelectedDeck(deckId);
    setSelectedPointId(null);
    setExpandedGroupKey(null);
  };

  const currentLayout = selectedArea !== "ALL"
    ? getLayout(selectedArea, selectedArea === "ORF" ? "ORF" : selectedFacility, selectedDeck)
    : null;
  const currentLayoutImage = currentLayout?.image || "/images/layout-orf.png";
  const availableFacilities = selectedArea === "ORF"
    ? [{ id: "ALL", name: "Semua Fasilitas" }, ...ORF_FACILITIES.map((id) => ({ id, name: id }))]
    : selectedArea === "ALL" ? [] : getFacilitiesByArea(selectedArea);
  const availableDecks = selectedArea !== "ALL" ? getDecksByFacility(selectedArea, selectedFacility) : [];

  useEffect(() => {
    fetchData();
    
    // Refresh data when window becomes visible again (user switches back to tab)
    const handleVisibilityChange = () => {
      if (!document.hidden) {
        fetchData();
      }
    };
    
    document.addEventListener('visibilitychange', handleVisibilityChange);
    
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  const fetchData = async () => {
    try {
      setLoading(true);

      console.log('📊 Fetching active permit data for the site plot');

      const permitResponse = await apiFetch('/api/site-plot-visualization', { cache: 'no-store' });
      const permitResult = await permitResponse.json();

      console.log('📋 API Response:', permitResult);

      if (permitResult.success) {
        const permits = permitResult.data.allPoints;
        console.log(`📦 Total active permits from API: ${permits.length}`);

        // The API returns only permits whose authoritative lifecycle is ACTIVE.
        const convertedPermits = permits
          .filter((permit) => permit.lifecycleStatus === 'ACTIVE')
          .map((permit) => {
            const coords = parseCoordinates(permit.coordinates, permit.zone);
            const result = {
              id: permit.id,
              x: coords.x,
              y: coords.y,
              type: getPlotWorkType(permit.workType),
              status: getPlotStatus(permit),
              workLocation: permit.workLocation,
              coordinates: permit.coordinates,
              originalStatus: permit.status,
              lifecycleStatus: permit.lifecycleStatus,
              shiftOperationalStatus: permit.shiftOperationalStatus,
              lifecycleVerificationRequired: permit.lifecycleVerificationRequired,
              lifecycleVerificationReason: permit.lifecycleVerificationReason,
              workProgressStatus: permit.workProgressStatus,
              progressPercentage: permit.progressPercentage ?? 0,
              workShift: permit.workShift,
              permitNumber: permit.permitNumber,
              location: permit.workLocation,
              description: permit.workDescription,
              startDate: permit.startDate,
              endDate: permit.endDate,
              approvedValidityStart: permit.approvedValidityStart,
              approvedValidityEnd: permit.approvedValidityEnd,
              startTime: new Date(permit.startDate).toLocaleDateString("id-ID", {
                day: "2-digit",
                month: "2-digit",
                year: "numeric"
              }),
              endTime: new Date(permit.endDate).toLocaleDateString("id-ID", {
                day: "2-digit",
                month: "2-digit",
                year: "numeric"
              }),
              performingAuthority: permit.performingAuthority || "N/A",
              zone: permit.zone,
              areaName: permit.areaName || "ORF",
              area: permit.zone,
              company: permit.company,
              riskLevel: permit.riskLevel,
            };

            return result;
          });

        console.log(`🎯 Final converted permits: ${convertedPermits.length}`);
        console.log('📍 Plot points to display:', convertedPermits);
        
        setPlotPoints(convertedPermits);
      }
    } catch (error) {
      console.error("Error fetching data:", error);
    } finally {
      setLoading(false);
    }
  };

  const getZoneCoordinates = (zone) => {
    // Berdasarkan layout gambar site plan yang diberikan
    const zoneAreas = {
      PRC: {
        // Processing Area - Area merah di kanan
        minX: 50,
        maxX: 85,
        minY: 15,
        maxY: 65,
      },
      UTL: {
        // Utilities - Area orange di atas tengah
        minX: 25,
        maxX: 50,
        minY: 10,
        maxY: 25,
      },
      BLD: {
        // Building - Area kuning di kiri atas
        minX: 5,
        maxX: 25,
        minY: 15,
        maxY: 40,
      },
      GMS: {
        // Gas Metering Station - Area abu-abu di tengah
        minX: 45,
        maxX: 55,
        minY: 25,
        maxY: 35,
      },
      CCR: {
        // Central Control Room - Area biru di tengah
        minX: 30,
        maxX: 45,
        minY: 20,
        maxY: 35,
      },
      OY: {
        // Open Yard - Area hijau besar di bawah
        minX: 25,
        maxX: 75,
        minY: 40,
        maxY: 75,
      },
      NBL: {
        // New Building/Laboratory - Area hijau di kanan bawah
        minX: 60,
        maxX: 80,
        minY: 50,
        maxY: 70,
      },
      WS: {
        // Workshop/Warehouse - Area hijau di kiri bawah
        minX: 5,
        maxX: 35,
        minY: 60,
        maxY: 85,
      },
    };

    const area = zoneAreas[zone];
    if (!area) {
      // Default area jika zona tidak dikenal
      return {
        x: Math.random() * 80 + 10,
        y: Math.random() * 80 + 10,
      };
    }

    // Generate koordinat random dalam area zona
    return {
      x: Math.random() * (area.maxX - area.minX) + area.minX,
      y: Math.random() * (area.maxY - area.minY) + area.minY,
    };
  };

  const parseCoordinates = (coordinates, zone = null) => {
    if (!coordinates) {
      // Jika tidak ada koordinat, generate berdasarkan zona
      if (zone) {
        return getZoneCoordinates(zone);
      }
      return {
        x: Math.random() * 80 + 10,
        y: Math.random() * 80 + 10,
      };
    }

    try {
      // Try parsing as JSON first
      const parsed = JSON.parse(coordinates);
      if (parsed.x !== undefined && parsed.y !== undefined) {
        return parsed;
      }
    } catch {
      // Try parsing as string format "x,y" or "x;y"
      if (coordinates.includes(",")) {
        const [x, y] = coordinates.split(",");
        const parsedX = parseFloat(x);
        const parsedY = parseFloat(y);
        if (!isNaN(parsedX) && !isNaN(parsedY)) {
          return { x: parsedX, y: parsedY };
        }
      } else if (coordinates.includes(";")) {
        const [x, y] = coordinates.split(";");
        const parsedX = parseFloat(x);
        const parsedY = parseFloat(y);
        if (!isNaN(parsedX) && !isNaN(parsedY)) {
          return { x: parsedX, y: parsedY };
        }
      }
    }

    // Fallback: generate based on zone
    if (zone) {
      return getZoneCoordinates(zone);
    }

    return {
      x: Math.random() * 80 + 10,
      y: Math.random() * 80 + 10,
    };
  };

  const getFilteredPoints = () => {
    let filtered = plotPoints;

    if (selectedArea !== "ALL") {
      filtered = filtered.filter((point) => {
        const pArea = (point.areaName || "ORF").toUpperCase();
        return pArea === selectedArea.toUpperCase();
      });

      // Filter by Facility if applicable
      if (selectedArea === "ORF" && selectedFacility !== "ALL") {
        filtered = filtered.filter((point) => point.zone?.trim().toUpperCase() === selectedFacility);
      } else if (selectedArea !== "ORF" && selectedFacility !== "DEFAULT" && availableFacilities.length > 1) {
        filtered = filtered.filter((point) => {
          const loc = parseLocationFromPermit(point);
          return loc.facilityId === selectedFacility;
        });
      }

      // Filter by Deck if applicable
      if (selectedDeck && selectedDeck !== "DEFAULT" && availableDecks.length > 1) {
        filtered = filtered.filter((point) => {
          const loc = parseLocationFromPermit(point);
          return loc.deckId === selectedDeck;
        });
      }
    }

    if (selectedFilter !== "all") {
      filtered = filtered.filter((point) => point.type === selectedFilter);
    }

    if (selectedStatus !== "all") {
      filtered = filtered.filter((point) => point.status === selectedStatus);
    }

    return filtered;
  };

  const filteredPoints = getFilteredPoints();
  const markerGroups = groupPlotPoints(filteredPoints);
  const expandedGroup = markerGroups.find((group) => group.key === expandedGroupKey && group.points.length > 1);

  const filterOptions = [
    { value: "all", label: "Semua", color: "#6B7280" },
    ...Object.entries(PLOT_WORK_TYPES)
      .filter(([value]) => value !== "UNKNOWN" || plotPoints.some((point) => point.type === value))
      .map(([value, type]) => ({ value, ...type })),
  ];
  const zoneOptions = [
    { value: "PRC", label: "PRC", color: "#EF4444" },
    { value: "UTL", label: "UTL", color: "#F97316" },
    { value: "BLD", label: "BLD", color: "#EAB308" },
    { value: "OY", label: "OY", color: "#22C55E" },
    { value: "NBL", label: "NBL", color: "#16A34A" },
    { value: "CCR", label: "CCR", color: "#3B82F6" },
    { value: "WS", label: "WS", color: "#06B6D4" },
    { value: "GMS", label: "GMS", color: "#8B5CF6" },
  ];
  const statusOptions = [
    { value: "all", label: "Semua Status" },
    ...Object.entries(PLOT_STATUSES).map(([value, status]) => ({ value, ...status })),
  ];
  const statusLegend = [
    { label: "Open", shape: PLOT_STATUSES.OPEN.shape },
    { label: "Temporarily Closed", shape: PLOT_STATUSES.TEMPORARILY_CLOSED.shape },
    { label: "Awaiting Opening / Awaiting Re-Issuance", shape: PLOT_STATUSES.AWAITING_OPENING.shape },
    { label: "Verification Required / N/A", shape: PLOT_STATUSES.VERIFICATION_REQUIRED.shape },
    PLOT_STATUSES.NOT_OPENED,
    PLOT_STATUSES.CLOSED,
  ];
  if (loading) {
    return (
      <div className="flex h-screen bg-gray-50">
       
        <div className="flex-1 p-6 flex items-center justify-center">
          <div className="text-center">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary mx-auto"></div>
            <p className="text-gray-500 mt-4">Loading site plot plans...</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-gray-50 min-h-screen">
      <div className="p-4 lg:p-6">
        {/* Header */}
        <div className="bg-white rounded-lg shadow-md p-6 mb-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-5">
            <div>
              <div className="flex items-center gap-3">
                <h1 className="text-2xl font-bold text-quaternary">
                  Site Plot Plans
                </h1>
                <span className="px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wide bg-primary/10 text-primary border border-primary/20">
                  {selectedArea === "ALL" ? "Semua Area" : AREA_CONFIGS[selectedArea]?.fullName || selectedArea}
                </span>
              </div>
              <p className="text-gray-600 text-sm mt-1">
                Visualisasi lokasi kerja dan permit planning PHE WMO (ORF, LSB, East, West)
              </p>
            </div>
            <div className="flex items-center gap-6 self-end md:self-auto">
              <div className="text-right">
                <div className="text-sm font-semibold text-gray-700">
                  {selectedArea === "ALL" ? "PHE WMO (Semua Area)" : AREA_CONFIGS[selectedArea]?.tagline || `${selectedArea} PHE WMO`}
                </div>
                <div className="mt-1">
                  <span className="text-xs text-gray-500">Permit Aktif di Area</span>
                  <div className="text-3xl font-bold text-quaternary">
                    {loading ? "..." : filteredPoints.length}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Area Selector Tabs (ORF, LSB, East, West) */}
          <div className="border-t pt-4">
            <div className="flex items-center justify-between flex-wrap gap-2 mb-2">
              <span className="text-xs font-bold text-gray-500 uppercase tracking-wider">
                Pilihan Area Kerja Operasional:
              </span>
              <span className="text-xs text-gray-500">
                Pilih area untuk memfilter permit dan denah lokasi
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {Object.keys(AREA_CONFIGS).map((areaKey) => {
                const conf = AREA_CONFIGS[areaKey];
                const isSelected = selectedArea === areaKey;
                const areaPermitsCount = plotPoints.filter(p => (p.areaName || "ORF").toUpperCase() === areaKey.toUpperCase()).length;
                return (
                  <button
                    key={areaKey}
                    onClick={() => {
                      handleSelectArea(areaKey);
                    }}
                    className={`flex items-center justify-between px-4 py-3 rounded-xl border text-sm font-medium transition-all cursor-pointer ${
                      isSelected
                        ? `${conf.activeClass} border-transparent`
                        : "bg-gray-50 hover:bg-gray-100 text-gray-700 border-gray-200"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-lg">{conf.icon}</span>
                      <div className="text-left">
                        <div className="font-bold leading-tight">{conf.name}</div>
                        <div className={`text-[10px] leading-tight ${isSelected ? "text-white/80" : "text-gray-500"}`}>
                          {conf.fullName}
                        </div>
                      </div>
                    </div>
                    <span className={`text-xs px-2 py-0.5 rounded-full font-bold ${
                      isSelected ? "bg-white/20 text-white" : "bg-gray-200 text-gray-700"
                    }`}>
                      {areaPermitsCount}
                    </span>
                  </button>
                );
              })}
              
              {/* Option to view All Areas */}
              <button
                onClick={() => {
                  handleSelectArea("ALL");
                }}
                className={`flex items-center justify-between px-4 py-3 rounded-xl border text-sm font-medium transition-all cursor-pointer ${
                  selectedArea === "ALL"
                    ? "bg-gray-900 text-white shadow-md ring-2 ring-gray-400 border-transparent"
                    : "bg-gray-50 hover:bg-gray-100 text-gray-700 border-gray-200"
                }`}
              >
                <div className="flex items-center gap-2">
                  <span className="text-lg">🌐</span>
                  <div className="text-left">
                    <div className="font-bold leading-tight">Semua Area</div>
                    <div className={`text-[10px] leading-tight ${selectedArea === "ALL" ? "text-white/80" : "text-gray-500"}`}>
                      Semua Wilayah
                    </div>
                  </div>
                </div>
                <span className={`text-xs px-2 py-0.5 rounded-full font-bold ${
                  selectedArea === "ALL" ? "bg-white/20 text-white" : "bg-gray-200 text-gray-700"
                }`}>
                  {plotPoints.length}
                </span>
              </button>
            </div>
          </div>
        </div>

        {(availableFacilities.length > 1 || availableDecks.length > 1) && (
          <div className="mb-4 flex flex-wrap gap-4">
            {availableFacilities.length > 1 && (
              <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
                Fasilitas
                <select aria-label="Fasilitas" value={selectedFacility} onChange={(event) => handleSelectFacility(event.target.value)} className="rounded-lg border border-gray-200 bg-white px-3 py-2">
                  {availableFacilities.map((facility) => (
                    <option key={facility.id} value={facility.id}>{facility.name}</option>
                  ))}
                </select>
              </label>
            )}
            {availableDecks.length > 1 && (
              <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
                Deck
                <select aria-label="Deck" value={selectedDeck} onChange={(event) => handleSelectDeck(event.target.value)} className="rounded-lg border border-gray-200 bg-white px-3 py-2">
                  {availableDecks.map((deck) => (
                    <option key={deck.id} value={deck.id}>{deck.name}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}

        {/* 2 Column Layout */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 min-h-[calc(100vh-250px)]">
          {/* Left Column - Site Layout Map */}
          <div className="xl:col-span-7 flex flex-col">
            <div className="bg-white rounded-lg shadow-md p-6 flex-1">
              {/* Filter Section */}
              <div className="mb-6">
                <div className="flex justify-between items-center mb-4">
                  <h2 className="text-xl font-semibold text-quaternary">
                    Layout Denah Site: {selectedArea === "ALL" ? "Semua Area" : `${selectedArea} (${AREA_CONFIGS[selectedArea]?.fullName})`}
                  </h2>
                  <button
                    onClick={fetchData}
                    disabled={loading}
                    className="flex items-center gap-2 px-3 py-2 bg-quaternary text-white rounded-lg hover:bg-quaternary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <svg
                      className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                      />
                    </svg>
                    <span className="text-sm">Refresh</span>
                  </button>
                </div>
                
                {/* Filter Legend */}
                <div className="space-y-4 mb-6">
                  {/* Work Type Filter */}
                  <div>
                    <h3 className="text-sm font-medium text-gray-700 mb-2">
                      Filter by Work Type:
                    </h3>
                    <div className="flex flex-wrap gap-2">
                      {filterOptions.map((option) => (
                        <button
                          key={option.value}
                          aria-pressed={selectedFilter === option.value}
                          onClick={() => { setSelectedFilter(option.value); setExpandedGroupKey(null); setSelectedPointId(null); }}
                          className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs transition-all ${
                            selectedFilter === option.value
                              ? "bg-quaternary text-white"
                              : "bg-gray-100 hover:bg-gray-200"
                          }`}
                        >
                          <div
                            className="w-3 h-3 rounded-full"
                            style={{ backgroundColor: option.color }}
                          ></div>
                          <span className="font-medium">{option.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Status Filter */}
                  <div>
                    <h3 className="text-sm font-medium text-gray-700 mb-2">
                      Filter by Status:
                    </h3>
                    <div className="flex flex-wrap gap-2">
                      {statusOptions.map((option) => (
                        <button
                          key={option.value}
                          aria-pressed={selectedStatus === option.value}
                          onClick={() => { setSelectedStatus(option.value); setExpandedGroupKey(null); setSelectedPointId(null); }}
                          className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs transition-all ${
                            selectedStatus === option.value
                              ? "bg-quaternary text-white"
                              : "bg-gray-100 hover:bg-gray-200"
                          }`}
                        >
                          {option.shape && <span className="h-3 w-3"><MarkerSymbol shape={option.shape} color={selectedStatus === option.value ? "#fff" : undefined} /></span>}
                          <span className="font-medium">{option.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid gap-3 rounded-lg bg-gray-50 p-3 sm:grid-cols-2">
                    <section aria-label="Work Type Legend">
                      <h3 className="mb-2 text-xs font-medium text-gray-700">Work Type Legend</h3>
                      <ul className="space-y-2 text-xs">
                        {filterOptions.filter((option) => option.value !== "all").map(({ value, label, color }) => (
                          <li key={value} className="flex items-center gap-2">
                            <span className="h-3 w-3 shrink-0" style={{ backgroundColor: color }} />
                            {label}
                          </li>
                        ))}
                      </ul>
                    </section>
                    <section aria-label="Operational Status Legend">
                      <h3 className="mb-2 text-xs font-medium text-gray-700">Operational Status Legend</h3>
                      <ul className="space-y-2 text-xs">
                        {statusLegend.map(({ label, shape }) => (
                          <li key={label} className="flex items-center gap-2">
                            <span className="h-3 w-3 shrink-0"><MarkerSymbol shape={shape} /></span>
                            {label}
                          </li>
                        ))}
                      </ul>
                    </section>
                  </div>
                </div>
              </div>

              {/* Site Layout Map */}
              <div className="relative w-full flex-1">
                <div className="relative inline-block w-full h-full">
                  <div className="relative bg-gray-100 rounded-lg overflow-hidden h-full min-h-[400px]">
                    {/* Active Area Badge Overlay */}
                    <div className="absolute top-3 left-3 bg-white/95 backdrop-blur-sm px-3 py-1.5 rounded-lg shadow-sm border border-gray-200 z-10 flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-green-500 animate-pulse"></span>
                      <span className="text-xs font-bold text-gray-800">
                        {selectedArea === "ALL"
                          ? "Semua Area PHE WMO"
                          : `${selectedArea} - ${AREA_CONFIGS[selectedArea]?.fullName || selectedArea}`}
                      </span>
                    </div>

                    <Image
                      src={currentLayoutImage}
                      alt={`${selectedArea} Site Plot Plan Layout`}
                      width={1200}
                      height={800}
                      className="w-full h-full object-contain rounded-lg border bg-white"
                      priority
                    />

                    {/* Plot Points Overlay */}
                    {loading ? (
                      <div className="absolute inset-0 flex items-center justify-center bg-white bg-opacity-75 rounded-lg">
                        <div className="text-center">
                          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary mx-auto"></div>
                          <p className="text-sm text-gray-500 mt-2">
                            Loading permits...
                          </p>
                        </div>
                      </div>
                    ) : (
                      markerGroups.map(({ key, x, y, points }) => {
                        const [point] = points;
                        const grouped = points.length > 1;
                        const workType = PLOT_WORK_TYPES[point.type];
                        const status = PLOT_STATUSES[point.status];
                        const title = grouped
                          ? `${points.length} permit pada koordinat yang sama`
                          : `${point.permitNumber} - ${point.location} · ${workType.label} · ${status.label}`;
                        const selected = points.some((item) => item.id === selectedPointId);
                        return (
                          <button
                            key={key}
                            type="button"
                            className={`absolute flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full transition-transform hover:scale-125 ${grouped ? "min-h-7 min-w-7 border-2 border-white bg-quaternary px-1 text-xs font-bold text-white shadow-lg" : "h-6 w-6 p-0.5 drop-shadow-md"} ${selected || expandedGroup?.key === key ? "z-20 scale-125 ring-2 ring-blue-400" : ""}`}
                            style={{ left: `${x}%`, top: `${y}%` }}
                            title={title}
                            aria-label={title}
                            aria-expanded={grouped ? expandedGroup?.key === key : undefined}
                            aria-controls={grouped && expandedGroup?.key === key ? "plot-permit-group" : undefined}
                            onClick={() => {
                              setExpandedGroupKey(grouped && expandedGroupKey !== key ? key : null);
                              setSelectedPointId(grouped ? null : point.id);
                            }}
                          >
                            {grouped ? points.length : <MarkerSymbol shape={status.shape} color={workType.color} />}
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Right Column - Permit Details */}
          <div className="xl:col-span-5 flex flex-col space-y-6">
            {expandedGroup && (
              <section id="plot-permit-group" aria-label="Daftar permit di koordinat ini" className="rounded-lg bg-white p-6 shadow-md">
                <h3 className="mb-3 font-semibold text-quaternary">{expandedGroup.points.length} permit di titik ini</h3>
                <ul className="grid gap-2">
                  {expandedGroup.points.map((point) => {
                    const workType = PLOT_WORK_TYPES[point.type];
                    const status = PLOT_STATUSES[point.status];
                    return (
                      <li key={point.id}>
                        <button
                          type="button"
                          aria-pressed={selectedPointId === point.id}
                          onClick={() => setSelectedPointId(point.id)}
                          className="flex w-full items-center gap-3 rounded-lg border border-gray-200 px-3 py-2 text-left hover:bg-gray-50 aria-pressed:border-quaternary"
                        >
                          <span className="h-5 w-5 shrink-0"><MarkerSymbol shape={status.shape} color={workType.color} /></span>
                          <span>
                            <span className="block text-sm font-semibold">{point.permitNumber}</span>
                            <span className="block text-xs text-gray-600">{workType.label} · {status.label}</span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
            {/* Detail Permit */}
            <div className="bg-white rounded-lg shadow-md p-6 flex-1">
              <h3 className="text-xl font-semibold text-quaternary mb-6">
                Detail Permit
              </h3>
              {selectedPoint ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-medium text-gray-500">
                    No. Permit
                  </label>
                  <div className="text-lg font-semibold mt-1">
                    {selectedPoint.permitNumber}
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium text-gray-500">
                    Lifecycle Status
                  </label>
                  <div
                    className={`inline-block px-3 py-1 rounded-full text-xs font-medium mt-1 ${
                      selectedPoint.status === "active"
                        ? "bg-green-100 text-green-800"
                        : selectedPoint.status === "OPEN"
                        ? "bg-green-100 text-green-800"
                        : selectedPoint.status === "pending"
                        ? "bg-yellow-100 text-yellow-800"
                        : selectedPoint.status === "completed"
                        ? "bg-blue-100 text-blue-800"
                        : selectedPoint.status === "cancelled"
                        ? "bg-red-100 text-red-800"
                        : "bg-gray-100 text-gray-800"
                    }`}
                  >
                    {displayLabel(LIFECYCLE_LABELS, selectedPoint.lifecycleStatus)}
                  </div>
                </div>
                
                <div>
                  <label className="text-sm font-medium text-gray-500">
                    Approval Status
                  </label>
                  <div
                    className={`inline-block px-3 py-1 rounded-full text-xs font-medium mt-1 ${
                      selectedPoint.originalStatus === "FULLY_APPROVED"
                        ? "bg-green-100 text-green-800"
                        : "bg-gray-100 text-gray-800"
                    }`}
                  >
                    {selectedPoint.originalStatus === "FULLY_APPROVED"
                      ? "Fully Approved"
                      : selectedPoint.originalStatus?.replaceAll('_', ' ') || '—'}
                  </div>
                </div>

                <div>
                  <label className="text-sm font-medium text-gray-500">
                    Shift Operational Status
                  </label>
                  <div className="mt-1 font-medium">
                    {selectedPoint.lifecycleVerificationRequired
                      ? 'Verification Required'
                      : displayLabel(OPERATIONAL_LABELS, selectedPoint.shiftOperationalStatus)}
                    {selectedPoint.lifecycleVerificationRequired && (
                      <p className="mt-1 text-xs font-normal text-red-700">{selectedPoint.lifecycleVerificationReason || 'Status operasional perlu diverifikasi.'}</p>
                    )}
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium text-gray-500">
                    Work Progress
                  </label>
                  <div className="mt-1 font-medium">
                    {selectedPoint.progressPercentage ?? 0}% · {displayLabel(PROGRESS_LABELS, selectedPoint.workProgressStatus)}
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium text-gray-500">
                    Work Shift
                  </label>
                  <div className="mt-1 font-medium">
                    {selectedPoint.workShift || '—'}
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium text-gray-500">
                    Approved Validity
                  </label>
                  <div className="mt-1 text-sm font-medium">
                    {formatWibDateTime(selectedPoint.approvedValidityStart)} – {formatWibDateTime(selectedPoint.approvedValidityEnd)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="text-sm font-medium text-gray-500">
                    Tipe Pekerjaan
                  </label>
                  <div className="flex items-center gap-2 mt-1">
                    <div
                      className="w-3 h-3 rounded-full"
                      style={{
                        backgroundColor: PLOT_WORK_TYPES[selectedPoint.type].color,
                      }}
                    ></div>
                    <span className="font-medium">{selectedPoint.type}</span>
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium text-gray-500">
                    Area Kerja
                  </label>
                  <div className="mt-1">
                    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-bold ${
                      (selectedPoint.areaName || 'ORF') === 'ORF' ? 'bg-blue-100 text-blue-800' :
                      (selectedPoint.areaName || 'ORF') === 'LSB' ? 'bg-purple-100 text-purple-800' :
                      (selectedPoint.areaName || 'ORF') === 'East' ? 'bg-amber-100 text-amber-800' :
                      'bg-emerald-100 text-emerald-800'
                    }`}>
                      {selectedPoint.areaName || 'ORF'}
                    </span>
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium text-gray-500">
                    Zona Lokasi
                  </label>
                  <div className="flex items-center gap-2 mt-1">
                    <div
                      className="w-3 h-3 rounded-full"
                      style={{
                        backgroundColor:
                          zoneOptions.find(
                            (a) => a.value === selectedPoint.zone
                          )?.color || "#6B7280",
                      }}
                    ></div>
                    <span className="font-medium">{selectedPoint.zone}</span>
                  </div>
                </div>
              </div>

              <div>
                <label className="text-sm font-medium text-gray-500">
                  Lokasi Pekerjaan
                </label>
                <div className="font-medium mt-1">{selectedPoint.location}</div>
              </div>

              <div>
                <label className="text-sm font-medium text-gray-500">
                  Deskripsi Pekerjaan
                </label>
                <div className="text-sm mt-1 p-3 bg-gray-50 rounded-lg">
                  {selectedPoint.description}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-medium text-gray-500">
                    Tanggal Mulai
                  </label>
                  <div className="font-medium mt-1">
                    {selectedPoint.startTime}
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium text-gray-500">
                    Tanggal Selesai
                  </label>
                  <div className="font-medium mt-1">
                    {selectedPoint.endTime}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-medium text-gray-500">
                    Performing Authority
                  </label>
                  <div className="font-medium mt-1">
                    {selectedPoint.performingAuthority}
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium text-gray-500">
                    Company
                  </label>
                  <div className="font-medium mt-1">
                    {selectedPoint.company || "N/A"}
                  </div>
                </div>
              </div>
            </div>
            ) : (
              <div className="text-center text-gray-500 py-12">
                <div className="w-16 h-16 mx-auto mb-4 text-gray-300">
                  <svg fill="currentColor" viewBox="0 0 20 20">
                    <path fillRule="evenodd" d="M10 2C5.58 2 2 5.58 2 10s3.58 8 8 8 8-3.58 8-8-3.58-8-8-8zM9 9a1 1 0 112 0v4a1 1 0 11-2 0V9zm1-3a1 1 0 100 2 1 1 0 000-2z" clipRule="evenodd" />
                  </svg>
                </div>
                <h4 className="text-lg font-medium text-gray-900 mb-2">
                  Pilih Permit
                </h4>
                <p className="text-sm">
                  Klik pada titik di denah untuk melihat detail permit yang dipilih
                </p>
              </div>
            )}
            </div>

            {/* Statistik dan Ringkasan */}
            <div className="bg-white rounded-lg shadow-md p-6">
              <h3 className="text-xl font-semibold text-quaternary mb-6">
                Statistik Permit
              </h3>
              {loading ? (
                <div className="text-center py-8">
                  <div className="animate-pulse space-y-4">
                    <div className="h-4 bg-gray-200 rounded w-3/4"></div>
                    <div className="h-4 bg-gray-200 rounded w-1/2"></div>
                    <div className="h-4 bg-gray-200 rounded w-2/3"></div>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="bg-gradient-to-r from-blue-50 to-blue-100 p-4 rounded-lg">
                    <div className="flex justify-between items-center">
                      <span className="text-sm font-medium text-blue-700">Total Permit</span>
                      <span className="text-2xl font-bold text-blue-800">
                        {filteredPoints.length}
                      </span>
                    </div>
                  </div>
                  
                  <div className="grid grid-cols-2 gap-2">
                    <div className="bg-red-50 p-3 rounded-lg">
                      <div className="text-center">
                        <div className="text-lg font-bold text-red-600">
                          {
                            filteredPoints.filter((p) =>
                              p.type === "HW"
                            ).length
                          }
                        </div>
                        <div className="text-xs text-red-600 font-medium">Hot Work</div>
                      </div>
                    </div>
                    <div className="bg-yellow-50 p-3 rounded-lg">
                      <div className="text-center">
                        <div className="text-lg font-bold text-yellow-600">
                          {
                            filteredPoints.filter((p) =>
                              p.type === "CW"
                            ).length
                          }
                        </div>
                        <div className="text-xs text-yellow-600 font-medium">Critical Work</div>
                      </div>
                    </div>
                    <div className="bg-blue-50 p-3 rounded-lg">
                      <div className="text-center">
                        <div className="text-lg font-bold text-blue-600">
                          {
                            filteredPoints.filter((p) =>
                              p.type === "GW"
                            ).length
                          }
                        </div>
                        <div className="text-xs text-blue-600 font-medium">General Work</div>
                      </div>
                    </div>
                    <div className="bg-gray-50 p-3 rounded-lg">
                      <div className="text-center">
                        <div className="text-lg font-bold text-gray-600">
                          {
                            filteredPoints.filter((p) =>
                              p.type === "BC"
                            ).length
                          }
                        </div>
                        <div className="text-xs text-gray-600 font-medium">Breaking Containment</div>
                      </div>
                    </div>
                  </div>

                  <div className="pt-4 border-t">
                    {[
                      ['Active (Lifecycle)', (point) => point.lifecycleStatus === 'ACTIVE', 'text-green-600'],
                      ['Open', (point) => point.status === 'OPEN', 'text-green-600'],
                      ['Awaiting Opening', (point) => point.status === 'AWAITING_OPENING', 'text-yellow-600'],
                      ['Temporarily Closed', (point) => point.status === 'TEMPORARILY_CLOSED', 'text-orange-600'],
                      ['Awaiting Re-Issuance', (point) => point.status === 'AWAITING_REISSUANCE', 'text-amber-600'],
                    ].map(([label, predicate, color]) => (
                      <div key={label} className="flex justify-between items-center py-2">
                        <span className="text-sm text-gray-600">{label}</span>
                        <span className={`font-semibold ${color}`}>{filteredPoints.filter(predicate).length}</span>
                      </div>
                    ))}
                    <div className="flex justify-between items-center py-2">
                      <span className="text-sm text-gray-600">Rata-rata Progress</span>
                      <span className="font-semibold text-quaternary">
                        {filteredPoints.length
                          ? Math.round(filteredPoints.reduce((sum, point) => sum + Number(point.progressPercentage || 0), 0) / filteredPoints.length)
                          : 0}%
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
        <p className="mt-6 border-t border-gray-200 pt-3 text-xs text-gray-600">
          Informasi pada Site Plot Plans ditampilkan berdasarkan status permit dan pembaruan terakhir oleh petugas yang berwenang. Pelaksanaan pekerjaan tetap mengacu pada prosedur SIKA yang berlaku.
        </p>
      </div>
    </div>
  );
}

export default withAuth(SitePlotPlans);
