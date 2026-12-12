import sports


def test_atp_table_date_is_read_from_the_payload():
    assert sports._as_of({"date": "2026-11-17T00:00Z", "ranks": []}) == "2026-11-17"
    assert sports._as_of({"lastUpdated": "2026-11-24"}) == "2026-11-24"
    assert sports._as_of({"name": "ATP"}) is None and sports._as_of([]) is None
