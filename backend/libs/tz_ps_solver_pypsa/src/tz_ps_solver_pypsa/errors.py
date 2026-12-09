class UnweightedMeasureError(Exception):
    def __init__(self, measure: str) -> None:
        self.measure = measure
        super().__init__(measure)

    def __str__(self) -> str:
        return (
            f"the PyPSA solver has no snapshot weighting for the over-time measure {self.measure!r}"
        )
