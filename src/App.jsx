import React, { useState, useEffect, useMemo } from 'react';
import { mockData, systemConfig as localSystemConfig } from './data';
import './App.css'; 
import 'bootstrap/dist/css/bootstrap.min.css'; 

// Static definitions derived from registry for labels
const METRIC_REGISTRY = localSystemConfig.metrics;

// Soft Recommendation Helper: Budget proximity scoring
const calculateBudgetScore = (price, maxBudget) => {
  if (price <= maxBudget) return 100;
  const penalty = ((price - maxBudget) / Math.max(maxBudget, 1)) * 100;
  return Math.max(0, 100 - penalty);
};

const App = () => {
  // --- States ---
  const [packages, setPackages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [comparisonList, setComparisonList] = useState([]);
  const [showRecommendations, setShowRecommendations] = useState(false);
  
  const [formData, setFormData] = useState(null);

  // Real System Logic: Simulate API Data Fetch
  useEffect(() => {
    const fetchDatabase = async () => {
      // In a real system, this would be: fetch('/api/packages')
      setPackages(mockData);
      
      // Initialize Form Data dynamically based on the first available package
      if (mockData.length > 0) {
        const initialBudget = Math.max(10, Math.min(2500, mockData[0].price)); // Clamp initial budget to 10-2500
        setFormData({
          type: mockData[0].type,
          simType: "Prepaid",
          budget: initialBudget, // Use clamped value
          dataUsage: "Medium",
          voiceUsage: "Medium",
          smsUsage: "Medium",
          validity: String(mockData[0].validity),
          categories: mockData[0].target_profiles.slice(0, 1),
        });
      }
      setLoading(false);
    };
    fetchDatabase();
  }, []);

  // --- 2. Dynamic Metadata Discovery ---
  const meta = useMemo(() => {
    if (!packages?.length) return { maxPrice: 0, minPrice: 0, avgPrice: 0, types: [], allCategories: [] };
    const prices = packages.map(p => p.price || 0);
    return {
      maxPrice: Math.max(...prices),
      minPrice: Math.min(...prices),
      avgPrice: Math.round(prices.reduce((a, b) => a + b, 0) / prices.length),
      types: [...new Set(packages.map(p => p.type))],
      allCategories: [...new Set(packages.flatMap(p => p.target_profiles))]
    };
  }, [packages]);

  // NEW: Filter categories based on currently selected Type to prevent empty sections
  const availableCategories = useMemo(() => {
    if (!packages?.length || !formData) return [];
    const filtered = packages.filter(p =>
      p.type === formData.type && (p.simType === formData.simType || p.simType === "Both")
    );
    return [...new Set(filtered.flatMap(p => p?.target_profiles || []))];
  }, [packages, formData?.type, formData?.simType]);

  // Filter validities based on dynamic intersection of Type + Profile (now an array)
  const availableValidities = useMemo(() => {
    if (!formData || !Array.isArray(formData?.categories) || formData.categories.length === 0 || !packages?.length) {
      return [];
    }
    return [...new Set(
      packages.filter(p => {
        if (p.type !== formData.type) return false;
        if (p.simType !== "Both" && p.simType !== formData.simType) return false;

        const profiles = p?.target_profiles || [];
        // Many-to-Many logic: A validity is valid if it belongs to a package that matches ANY of the user's selected categories.
        return formData.categories.some(cat => profiles.includes(cat));
      }).map(p => p.validity)
    )].sort((a, b) => a - b); // Sort numerically
  }, [packages, formData?.type, formData?.categories, formData?.simType]);

  // --- 3. Dynamic Recommendation Engine ---
  const recommendations = useMemo(() => {
    if (!formData) return [];
    const userBudget = parseFloat(formData?.budget || 0);
    const userValidity = parseInt(formData?.validity, 10) || 0;
    const userCategories = formData.categories; // User's selected profile categories (now an array)
    const userType = formData.type; // User's selected package type (Data/Voice/SMS)
    const userSimType = formData.simType; // User's selected SIM type (Prepaid/Postpaid)

    if (!Array.isArray(userCategories) || userCategories.length === 0 || !packages?.length) {
      return [];
    }
    if (!userType || !userValidity) return [];
    
    const currentTypeMeta = localSystemConfig.metrics?.[userType];
    if (!currentTypeMeta) return [];

    const metricKey = currentTypeMeta.key;
    const options = currentTypeMeta.options || [];
    const usagePreference = formData?.[`${metricKey}Usage`] || 'Medium';
    const usageIndex = options.indexOf(usagePreference);

    // Many-to-Many Filter: Filter for packages that match ANY of the user's selected categories.
    // This ensures that only truly compatible packages are considered.
    const allRelevantPackagesForMetric = packages.filter(pkg => {
      const profiles = pkg?.target_profiles || [];
      
      // Check if ANY of the user's selected categories match the package's profiles
      const isCompatible = userCategories.some(cat => profiles.includes(cat));
      
      // 2. Add other hard filters (Type, SIM, and Validity)
      const isCorrectType = pkg?.type === userType;
      const isCorrectSim = pkg?.simType === userSimType || pkg?.simType === "Both";
      // Removed isCorrectValidity from hard filter to allow "Alt. Validity" badges
      return isCompatible && isCorrectType && isCorrectSim;
    });

    const maxMetricOverall = localSystemConfig.maxMetrics?.[metricKey] || 1;

    // 1. Generate Raw Scores for all relevant packages
    const rawScoredPackages = allRelevantPackagesForMetric.map(pkg => {
      let baseScore = 0;
      const profiles = pkg?.target_profiles || [];
      const intersectionCount = userCategories.filter(cat => profiles.includes(cat)).length;

      if (intersectionCount > 0) {
        baseScore += (localSystemConfig.weights?.PROFILE_AFFINITY || 30) * (intersectionCount / userCategories.length);
      }
      const budgetScore = calculateBudgetScore(pkg?.price || 0, userBudget);
      baseScore += (budgetScore * ((localSystemConfig.weights?.BUDGET_PROXIMITY || 30) / 100));
      if (pkg?.validity === userValidity) {
        baseScore += (localSystemConfig.weights?.VALIDITY_MATCH || 20);
      }
      const normalizedMetric = (pkg?.[metricKey] || 0) / maxMetricOverall;
      if (usageIndex === 2) {
        baseScore += normalizedMetric * (localSystemConfig.weights?.USAGE_ALIGNMENT || 20);
      } else if (usageIndex === 0) {
        baseScore += (1 - normalizedMetric) * (localSystemConfig.weights?.USAGE_ALIGNMENT || 20);
      } else {
        const distFromMid = Math.abs(normalizedMetric - 0.5);
        baseScore += (0.5 - distFromMid) * 2 * (localSystemConfig.weights?.USAGE_ALIGNMENT || 20);
      }

      const totalPossibleWeight = (localSystemConfig.weights?.PROFILE_AFFINITY || 30) + 
                                  (localSystemConfig.weights?.BUDGET_PROXIMITY || 30) + 
                                  (localSystemConfig.weights?.VALIDITY_MATCH || 20) + 
                                  (localSystemConfig.weights?.USAGE_ALIGNMENT || 20);
      
      const finalScore = (baseScore / Math.max(totalPossibleWeight, 1)) * 100;
      return { ...pkg, matchScore: Math.round(finalScore) };
    });

    // Identify THE single Perfect Match Candidate
    // MUST match preferred validity and be within the selected budget.
    // Among candidates, we pick the one with the highest price (closest to the user's budget).
    const perfectCandidates = rawScoredPackages.filter(p => 
      p.price <= userBudget && p.validity === userValidity
    );
    const perfectMatchCandidate = perfectCandidates.sort((a, b) => {
      if (b.price !== a.price) return b.price - a.price; // Primary: Price proximity
      return b.matchScore - a.matchScore; // Tie-breaker: Best value
    })[0];
    const perfectId = perfectMatchCandidate?.id;

    
    const scoredPackages = rawScoredPackages
    .sort((a, b) => {
      if (a.price !== b.price) return a.price - b.price;
      if (b.data !== a.data) return b.data - a.data;
      return b.validity - a.validity;
    }) 
    .filter((pkg, index, self) => {
      // Protect the Perfect Match from being deduped out
      if (pkg.id === perfectId) return true;
      return index === self.findIndex((t) => 
        t.data === pkg.data && 
        t.voice === pkg.voice && 
        t.sms === pkg.sms && 
        t.validity === pkg.validity
      );
    })
    .filter((currentPkg, currentIndex, allPackages) => {
      if (currentPkg.id === perfectId) return true; // Protect Perfect Match from being dominated
      if (perfectMatchCandidate && currentPkg.price === perfectMatchCandidate.price) return true; // Protect same-price packages

      // Value Dominance Filter: Remove packages that are strictly worse than a cheaper/equally priced package.
      //    This addresses issues like a higher-priced package offering less data.
      for (let i = 0; i < currentIndex; i++) {
        const prevPkg = allPackages[i];
        if (prevPkg.id === perfectId) continue;

        // 'prevPkg' (which is cheaper or same price) dominates 'currentPkg' if:
        // - prevPkg offers MORE or EQUAL data, voice, SMS, and validity
        // - AND prevPkg is strictly cheaper OR offers strictly more of at least one metric
        const isDataDominant = prevPkg.data >= currentPkg.data;
        const isVoiceDominant = prevPkg.voice >= currentPkg.voice;
        const isSmsDominant = prevPkg.sms >= currentPkg.sms;
        const isValidityDominant = prevPkg.validity >= currentPkg.validity;
        const isStrictlyBetter = prevPkg.price < currentPkg.price || prevPkg.data > currentPkg.data || prevPkg.voice > currentPkg.voice || prevPkg.sms > currentPkg.sms || prevPkg.validity > currentPkg.validity;

        if (isDataDominant && isVoiceDominant && isSmsDominant && isValidityDominant && isStrictlyBetter) {
          return false; // currentPkg is dominated by prevPkg, so filter it out
        }
      }
      return true; // currentPkg is not dominated by any previous (cheaper/same price) package
    });

    // 4. Global Leaderboard Guard & UI Ordering
    // Ensure the selected Perfect Match is at the very top.
    const sortedByRank = [...scoredPackages].sort((a, b) => {
      if (a.id === perfectId) return -1;
      if (b.id === perfectId) return 1;
      if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
      return a.price - b.price; // Tie-breaker: If percentages match, cheaper is better
    });

    // Step 2: Final Scoring and Badge Assignment
    let seenScores = new Set();
    return sortedByRank.map((pkg) => {
      const isPerfect = pkg.id === perfectId;
      let uniqueScore = isPerfect ? 100 : Math.min(99, pkg.matchScore);

      // Ensure every package has a unique score for UI clarity.
      while (seenScores.has(uniqueScore) && uniqueScore > 0) {
        uniqueScore--;
      }
      seenScores.add(uniqueScore);

      const badges = [];
      if (isPerfect) {
        badges.push({ text: "Perfect Match", class: "bg-primary" });
      } else {
        if ((pkg?.price || 0) > userBudget) badges.push({ text: `Over Budget`, class: "bg-danger" });
        if (pkg?.validity !== userValidity) badges.push({ text: `Alt. Validity`, class: "bg-warning text-dark" });
      }
      if (pkg.target_profiles?.length > 2) badges.push({ text: "Multi-User", class: "bg-info" });

      return { ...pkg, matchScore: uniqueScore, badges };
    });
  }, [formData, packages]);

  const { perfectMatches, alternativeOptions } = useMemo(() => {
    const matches = recommendations.filter(pkg => 
      pkg.badges?.some(b => b.text === "Perfect Match")
    );
    const pm = matches[0]; // Professional Baseline for comparison

    let alternatives = recommendations.filter(pkg => 
      !pkg.badges?.some(b => b.text === "Perfect Match") &&
      (pkg.badges?.some(b => b.text === "Over Budget" || b.text === "Alt. Validity") ||
       (pm && pkg.price === pm.price))
    );

    if (pm) {
      // Apply Price-to-Value Scaling relational constraint
      alternatives = alternatives.filter(alt => {
        const pmData = pm.data || 0;
        const altData = alt.data || 0;
        const pmVal = pm.validity || 0;
        const altVal = alt.validity || 0;

        if (alt.price < pm.price) {
          // Cheaper alternatives must have lower/equal value (data AND validity)
          return altData <= pmData && altVal <= pmVal;
        }
        if (alt.price > pm.price) {
          // Premium alternatives must have higher/equal value (data AND validity)
          return altData >= pmData && altVal >= pmVal;
        }
        return true; // Do not filter out packages with exact same price
      });

      // Progression Sorting: Economy-to-Premium ladder
      alternatives.sort((a, b) => a.price - b.price || b.matchScore - a.matchScore);
    }

    return { perfectMatches: matches, alternativeOptions: alternatives };
  }, [recommendations]);

  // --- Handlers ---
  const handleCategoryChange = (e) => {
    const { value, checked } = e.target;
    setFormData(prev => {
      let nextCategories = Array.isArray(prev.categories) ? [...prev.categories] : ["General"]; // Defensive copy
      if (checked) {
        nextCategories = [...(prev.categories || []), value];
      } else {
        nextCategories = (prev.categories || []).filter(cat => cat !== value);
      }
      // Ensure at least one category is always selected, e.g., "General"
      if (nextCategories.length === 0) {
        nextCategories = localSystemConfig.defaultCategories || ["General"];
      }
      return { ...prev, categories: nextCategories };
    });
    setShowRecommendations(false);
  };

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData(prev => {
      let next = { ...prev, [name]: value };

      if (name === "type" || name === "simType") {
        const allPossibleCatsForNewType = [...new Set(
          packages
            .filter(p => p?.type === next.type && (p?.simType === next.simType || p?.simType === "Both"))
            .flatMap(p => p?.target_profiles || [])
        )];

        // Filter out any previously selected categories that are no longer valid
        const stillValidSelectedCats = (next?.categories || []).filter(cat => allPossibleCatsForNewType.includes(cat));
        
        // If no previously selected categories are valid, or none were selected,
        // default to "General" if available, otherwise the first available category.
        if (stillValidSelectedCats.length === 0) {
          next.categories = allPossibleCatsForNewType.includes("General") ? ["General"] : (allPossibleCatsForNewType.length > 0 ? [allPossibleCatsForNewType[0]] : []);
        } else {
          next.categories = stillValidSelectedCats;
        }
      }

      // Real System Cascade: Re-evaluate Validity based on intersection of Type + SIM Type
      // (Category changes are handled by handleCategoryChange which triggers re-memoization)
      if (name === "type" || name === "simType") {
        const validVals = [...new Set(
          packages.filter(p =>
            p?.type === next.type &&
            (p?.simType === next.simType || p?.simType === "Both") &&
            (p?.target_profiles || []).some(cat => (next?.categories || []).includes(cat))
          )
                  .map(p => p?.validity)
        )];
        if (!validVals.includes(parseInt(next.validity, 10))) {
          next.validity = validVals.length > 0 ? String(Math.min(...validVals)) : "";
        }
      }

      return next;
    });
    setShowRecommendations(false);
  };

  const handleReset = () => {
    setFormData({
      ...formData,
      budget: 10, // Reset to the new minimum budget of 10
      categories: ["General"]
    });
    setShowRecommendations(false);
  };

  const handleBuy = (pkg) => {
    alert(`Redirecting to NTC Payment Gateway...\nPackage: ${pkg.name}\nAmount: Rs. ${pkg.price}`);
  };

  const toggleComparison = (pkg) => {
    setComparisonList(prev => {
      let next;
      if (prev.find(p => p.id === pkg.id)) {
        next = prev.filter(p => p.id !== pkg.id);
      } else if (prev.length < 3) {
        next = [...prev, pkg];
      } else {
        return prev;
      }
      // Professional Logic: Always keep the comparison table ordered by price
      return next.sort((a, b) => a.price - b.price);
    });
  };

  // Internal helper to render package cards consistently across grouped columns
  const renderPackageCard = (pkg, idx, isPerfect = false) => (
    <div className="col-12 mb-3" key={pkg.id}>
      <div className={`card h-100 border-0 shadow-sm transition-hover ${isPerfect && idx === 0 ? 'border-top border-success border-4' : ''}`}>
        <div className="card-body">
          {/* Price-First Header */}
          <div className="d-flex justify-content-between align-items-center mb-3">
            <h4 className="text-success fw-bold mb-0">Rs. {pkg.price}</h4>
            <span className="text-muted small fw-bold">{pkg.matchScore}% Match</span>
          </div>

          <div className="d-flex justify-content-between align-items-start mb-2">
            <div className="d-flex flex-wrap gap-1">
              {/* Display selected categories from the array */}
              {formData.categories.map(cat => (
                <span key={cat} className="badge bg-light text-primary border">{cat}</span>
              ))}
              {pkg.badges?.map((b, i) => (
                <span key={i} className={`badge ${b.class}`}>{b.text}</span>
              ))}
            </div>
          </div>
          <h6 className="text-secondary fw-bold mb-3">{pkg.name}</h6>
          
          {pkg.bonus && (
            <div className="alert alert-warning py-1 px-2 small mb-3 border-0">
              <strong>Bonus:</strong> {pkg.bonus}
            </div>
          )}
          
          <div className="row g-2 mb-4">
            <div className="col-4 text-center border-end">
              <div className="small text-muted">Data</div>
              <div className="fw-bold">{pkg.data > 0 ? `${pkg.data} GB` : '-'}</div>
            </div>
            <div className="col-4 text-center border-end">
              <div className="small text-muted">{localSystemConfig.metrics[pkg.type]?.unit || 'Units'}</div>
              <div className="fw-bold">
                {pkg.type === 'SMS' ? pkg.sms : pkg.voice > 0 ? `${pkg.voice} Min` : '-'}
              </div>
            </div>
            <div className="col-4 text-center">
              <div className="small text-muted">Days</div>
              <div className="fw-bold">{pkg.validity}</div>
            </div>
          </div>
          
          <div className="d-grid gap-2">
            <button className="btn btn-success fw-bold" onClick={() => handleBuy(pkg)}>
              Activate Package
            </button>
            <button 
              className={`btn btn-sm ${comparisonList.find(p => p.id === pkg.id) ? 'btn-danger' : 'btn-outline-primary'}`}
              onClick={() => toggleComparison(pkg)}
            >
              {comparisonList.find(p => p.id === pkg.id) ? 'Remove Comparison' : 'Compare'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  if (loading || !formData) return (
    <div className="vh-100 d-flex flex-column justify-content-center align-items-center bg-white">
      <div className="spinner-grow text-primary" role="status"></div>
      <p className="mt-3 fw-bold text-primary text-uppercase">Syncing NTC Package Database...</p>
    </div>
  );

  return (
    <div className="app-viewport bg-light">
      <style>
        {`
          .form-range::-webkit-slider-runnable-track {
            background-color: #adb5bd !important;
          }
          .form-range::-moz-range-track {
            background-color: #adb5bd !important;
          }
        `}
      </style>
      <header className="app-header bg-primary text-white py-3 shadow-sm">
        <div className="container-fluid px-4 d-flex justify-content-between align-items-center">
          <h1 className="h4 mb-0">NTC Self-Service </h1>
          <div className="small text-white-50">Package Count: {packages.length}</div>
        </div>
      </header>

      <div className="app-main-layout">
        {/* Dynamic Form Sidebar */}
        <aside className="sidebar-fixed bg-white border-end p-4 shadow-sm">
          <h5 className="mb-4 border-bottom pb-2 text-secondary">Usage Preferences</h5>
          
          <div className="mb-3">
            <label className="form-label small fw-bold text-uppercase">Service Type</label>
            <select name="type" className="form-select border-primary" value={formData.type} onChange={handleInputChange}>
              {meta.types.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>

          <div className="mb-3">
            <label className="form-label small fw-bold text-uppercase">SIM Type</label>
            <select name="simType" className="form-select" value={formData.simType} onChange={handleInputChange}>
              <option value="Prepaid">Prepaid</option>
              <option value="Postpaid">Postpaid</option>
            </select>
          </div>

          <div className="mb-4 budget-container">
            <label className="form-label small fw-bold text-uppercase d-flex justify-content-between">
              Monthly Budget <span>Rs. {formData.budget}</span>
            </label>
            <input 
              type="range" 
              name="budget"
              className="form-range" 
              min={10} // Set minimum budget to 10
              max={2500} // Set maximum budget to 2500
              step="10"
              value={formData.budget} 
              onChange={handleInputChange} 
            />
          </div>

          <div className="mb-4">
            <label className="form-label small fw-bold text-uppercase">Required Validity</label>
            <select name="validity" className="form-select" value={formData.validity} onChange={handleInputChange}>
              {availableValidities.map(v => (
                <option key={v} value={v}>{v} Days</option>
              ))}
            </select>
          </div>

          <div className="mb-4">
            <label className="form-label small fw-bold text-uppercase">User Profile</label>
            <div className="bg-light p-2 rounded border" style={{maxHeight: '150px', overflowY: 'auto'}}>
              {availableCategories.map(cat => (
                <div className="form-check" key={cat}>
                  <input 
                    className="form-check-input" 
                    type="checkbox" 
                    value={cat} 
                    id={`cat-${cat}`}
                    checked={formData.categories.includes(cat)}
                    onChange={handleCategoryChange}
                  />
                  <label className="form-check-label small" htmlFor={`cat-${cat}`}>
                    {cat}
                  </label>
                </div>
              ))}
            </div>
          </div>

          <div className="d-grid gap-2">
            <button className="btn btn-primary fw-bold mb-2" onClick={() => setShowRecommendations(true)}>
              Generate Recommendations
            </button>
            <button className="btn btn-outline-secondary btn-sm" onClick={handleReset}>
              Reset All Preferences
            </button>
          </div>
        </aside>

        {/* Dynamic Results Area */}
        <main className="flex-grow-1 d-flex flex-column overflow-hidden">
          {showRecommendations ? (
            <div className="d-flex h-100 overflow-hidden">
              {recommendations.length > 0 ? (
                <>
                  {/* Perfect Match Column */}
                  <section className="content-column-scrollable border-end p-4">
                    <h5 className="mb-4 text-primary border-bottom border-primary pb-2 border-3">Perfect Match</h5>
                    {perfectMatches.length > 0 ? (
                      perfectMatches.map((pkg, idx) => renderPackageCard(pkg, idx, true))
                    ) : (
                      <div className="p-5 text-center text-muted bg-white rounded border border-dashed mb-3">
                        <div className="fw-bold mb-2">No exact matches found.</div>
                        <div className="small">
                          {(() => {
                            const userVal = parseInt(formData.validity, 10);
                            const userBud = parseFloat(formData.budget);
                            
                            // Check if any package exists with the user's preferred validity
                            const hasValMatch = recommendations.some(p => p.validity === userVal);
                            
                            // Check if any package with preferred validity is within budget
                            const hasBudgetMatch = recommendations.some(p => 
                              p.validity === userVal && p.price <= userBud
                            );

                            if (!hasValMatch) {
                              return "No matches found. Please try adjusting your preferred validity.";
                            } else if (!hasBudgetMatch) {
                              return "No matches found. Please try increasing your budget.";
                            } else {
                              return "No packages match your current preferences.";
                            }
                          })()}
                        </div>
                      </div>
                    )}
                  </section>

                  {/* Alternative Options Column */}
                  <section className="content-column-scrollable p-4">
                    <h5 className="mb-4 text-secondary border-bottom border-secondary pb-2 border-3">Alternative Options</h5>
                    {alternativeOptions.length > 0 ? (
                      alternativeOptions.map((pkg, idx) => renderPackageCard(pkg, idx, false))
                    ) : (
                      <div className="p-5 text-center text-muted bg-white rounded border border-dashed mb-3">
                        No alternatives found.
                      </div>
                    )}
                  </section>
                </>
              ) : (
                <div className="flex-grow-1 p-5 text-center">
                  <div className="bg-white p-5 rounded shadow-sm border">
                    <h5 className="text-muted">No packages found for your criteria.</h5>
                    <p className="small text-muted">Try adjusting your budget or validity requirements.</p>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex-grow-1 d-flex align-items-center justify-content-center p-5">
              <div className="text-center p-5 rounded border border-dashed bg-white shadow-sm" style={{maxWidth: '500px'}}>
                <h4 className="text-secondary mb-0">Ready to assist you!</h4>
                <p className="text-muted mt-2">Adjust your preferences and click "Generate Recommendations".</p>
              </div>
            </div>
          )}

          {/* Comparison Table Section (Sticky Bottom) */}
          {comparisonList.length > 0 && (
            <div className="p-4 border-top bg-white flex-shrink-0 shadow-lg">
              <div className="card border-0 bg-dark text-white">
                <div className="card-body p-3">
                    <div className="d-flex justify-content-between align-items-center mb-4">
                      <h5 className="h6 mb-0">Live Comparison Table</h5>
                      <button 
                        type="button" 
                        className="btn-close btn-close-white" 
                        aria-label="Close"
                        onClick={() => setComparisonList([])}
                      ></button>
                    </div>
                    <div className="table-responsive">
                      <table className="table table-dark table-sm table-hover mb-0 align-middle text-center">
                        <thead>
                          <tr>
                            <th className="text-start" style={{ width: '180px' }}>Features</th>
                            {comparisonList.map(pkg => ( 
                              <th key={pkg.id}>{pkg.name}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          <tr>
                            <td className="text-start text-light fw-bold small">Price</td>
                            {comparisonList.map(pkg => <td key={pkg.id} className="text-white fw-bold">Rs. {pkg.price}</td>)}
                          </tr>
                          <tr>
                            <td className="text-start text-light fw-bold small">Data Allowance</td>
                            {comparisonList.map(pkg => <td key={pkg.id}>{pkg.data || '-'} GB</td>)}
                          </tr>
                          <tr>
                            <td className="text-start text-light fw-bold small">Validity</td>
                            {comparisonList.map(pkg => <td key={pkg.id}>{pkg.validity} Days</td>)}
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              </div>
          )}
        </main>
      </div>

      <footer className="app-footer bg-white border-top py-2 text-center text-muted small">
        &copy; {new Date().getFullYear()} Nepal Telecom. All Rights Reserved
      </footer>
    </div>
  );
};

export default App;
