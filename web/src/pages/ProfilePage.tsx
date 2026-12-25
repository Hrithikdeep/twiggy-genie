// Profile: delivery address and city, diet, allergies and default budget.
import { type FormEvent, useState } from "react";
import { api, CITIES, type Diet, DIETS, friendlyMessage, type Profile } from "../api.js";
import { rulesInForce } from "../lib/rules.js";

type Props = { profile: Profile; mustComplete: boolean; onSaved: (profile: Profile) => void };

export function ProfilePage({ profile, mustComplete, onSaved }: Props) {
  const [address, setAddress] = useState(profile.address ?? "");
  const [city, setCity] = useState(profile.city ?? "");
  const [diet, setDiet] = useState<Diet | "">(profile.diet ?? "");
  const [allergies, setAllergies] = useState(profile.allergens.join(", "));
  const [budget, setBudget] = useState(profile.default_budget?.toString() ?? "");
  const [status, setStatus] = useState<{ kind: "saved" | "error"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (city === "" || diet === "") return; // the selects are required
    setSaving(true);
    setStatus(null);
    try {
      const saved = await api.saveProfile({
        address: address.trim() === "" ? undefined : address.trim(),
        city,
        diet,
        allergens: allergies.split(",").map((part) => part.trim()).filter((part) => part !== ""),
        default_budget: budget === "" ? undefined : Number(budget),
      });
      setStatus({ kind: "saved", text: "Profile saved." });
      onSaved(saved);
    } catch (failure) {
      setStatus({ kind: "error", text: friendlyMessage(failure) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="page" id="main" tabIndex={-1}>
      <div className="page-head">
        <h1>Your profile</h1>
        <p className="muted">Genie checks every dish against these rules, in code, before it can reach your cart.</p>
      </div>
      {mustComplete ? (
        <p className="notice notice-info">Please choose your city and diet before chatting with Genie.</p>
      ) : (
        <div className="rules">
          <span className="rules-label" id="profile-rules">
            Rules in force
          </span>
          <ul className="chips" aria-labelledby="profile-rules">
            {rulesInForce(profile, { diet: null, avoid_allergens: [] }).map((rule) => (
              <li key={rule} className="chip">
                {rule}
              </li>
            ))}
          </ul>
        </div>
      )}
      <form className="card form" onSubmit={save}>
        <fieldset className="form-section">
          <legend>Delivery</legend>
          <label>
            Delivery address
            <input value={address} maxLength={300} autoComplete="street-address" onChange={(e) => setAddress(e.target.value)} />
          </label>
          <label>
            <span>City <span className="required">(required)</span></span>
            <select required value={city} onChange={(e) => setCity(e.target.value)}>
              <option value="">Choose a city</option>
              {CITIES.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </fieldset>
        <fieldset className="form-section">
          <legend>Your rules</legend>
          <label>
            <span>Diet <span className="required">(required)</span></span>
            <select required value={diet} onChange={(e) => setDiet(e.target.value as Diet)}>
              <option value="">Choose a diet</option>
              {DIETS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Allergies
            <input value={allergies} placeholder="peanut, shellfish" onChange={(e) => setAllergies(e.target.value)} />
            <span className="muted small">Separate them with commas. Dishes with these are never added.</span>
          </label>
          <label>
            Default budget (Rs)
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={100000}
              step={1}
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
            />
            <span className="muted small">Orders above this need a second yes.</span>
          </label>
        </fieldset>
        {status && (
          <p className={status.kind === "saved" ? "success-text" : "error-text"} role={status.kind === "saved" ? "status" : "alert"}>
            {status.text}
          </p>
        )}
        <button type="submit" className="button" disabled={saving}>
          {saving ? "Saving..." : "Save profile"}
        </button>
      </form>
      <p className="muted small">Signed in as {profile.email}</p>
    </main>
  );
}
