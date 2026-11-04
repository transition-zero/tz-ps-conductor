# Generated from Expression.g4 by ANTLR 4.13.2
# encoding: utf-8
from antlr4 import *
from io import StringIO
import sys
if sys.version_info[1] > 5:
	from typing import TextIO
else:
	from typing.io import TextIO

def serializedATN():
    return [
        4,1,23,91,2,0,7,0,2,1,7,1,2,2,7,2,2,3,7,3,2,4,7,4,2,5,7,5,2,6,7,
        6,2,7,7,7,2,8,7,8,2,9,7,9,1,0,1,0,1,0,1,0,1,0,1,1,1,1,1,1,5,1,29,
        8,1,10,1,12,1,32,9,1,1,2,3,2,35,8,2,1,2,1,2,1,2,3,2,40,8,2,1,2,3,
        2,43,8,2,1,3,1,3,1,3,1,3,1,3,1,4,1,4,3,4,52,8,4,1,4,1,4,1,4,1,5,
        1,5,1,5,1,5,5,5,61,8,5,10,5,12,5,64,9,5,1,5,1,5,1,6,1,6,1,6,1,6,
        1,6,1,6,1,6,1,6,5,6,76,8,6,10,6,12,6,79,9,6,1,6,1,6,3,6,83,8,6,1,
        7,1,7,1,8,1,8,1,9,1,9,1,9,0,0,10,0,2,4,6,8,10,12,14,16,18,0,4,1,
        0,9,10,2,0,1,2,19,19,2,0,1,2,18,20,1,0,3,8,88,0,20,1,0,0,0,2,25,
        1,0,0,0,4,34,1,0,0,0,6,44,1,0,0,0,8,49,1,0,0,0,10,56,1,0,0,0,12,
        67,1,0,0,0,14,84,1,0,0,0,16,86,1,0,0,0,18,88,1,0,0,0,20,21,3,2,1,
        0,21,22,3,18,9,0,22,23,3,2,1,0,23,24,5,0,0,1,24,1,1,0,0,0,25,30,
        3,4,2,0,26,27,7,0,0,0,27,29,3,4,2,0,28,26,1,0,0,0,29,32,1,0,0,0,
        30,28,1,0,0,0,30,31,1,0,0,0,31,3,1,0,0,0,32,30,1,0,0,0,33,35,5,10,
        0,0,34,33,1,0,0,0,34,35,1,0,0,0,35,42,1,0,0,0,36,39,5,18,0,0,37,
        38,5,11,0,0,38,40,3,6,3,0,39,37,1,0,0,0,39,40,1,0,0,0,40,43,1,0,
        0,0,41,43,3,6,3,0,42,36,1,0,0,0,42,41,1,0,0,0,43,5,1,0,0,0,44,45,
        5,1,0,0,45,46,5,12,0,0,46,47,3,8,4,0,47,48,5,13,0,0,48,7,1,0,0,0,
        49,51,3,14,7,0,50,52,3,10,5,0,51,50,1,0,0,0,51,52,1,0,0,0,52,53,
        1,0,0,0,53,54,5,17,0,0,54,55,3,14,7,0,55,9,1,0,0,0,56,57,5,14,0,
        0,57,62,3,12,6,0,58,59,5,16,0,0,59,61,3,12,6,0,60,58,1,0,0,0,61,
        64,1,0,0,0,62,60,1,0,0,0,62,63,1,0,0,0,63,65,1,0,0,0,64,62,1,0,0,
        0,65,66,5,15,0,0,66,11,1,0,0,0,67,82,3,14,7,0,68,69,5,8,0,0,69,83,
        3,16,8,0,70,71,5,2,0,0,71,72,5,12,0,0,72,77,3,16,8,0,73,74,5,16,
        0,0,74,76,3,16,8,0,75,73,1,0,0,0,76,79,1,0,0,0,77,75,1,0,0,0,77,
        78,1,0,0,0,78,80,1,0,0,0,79,77,1,0,0,0,80,81,5,13,0,0,81,83,1,0,
        0,0,82,68,1,0,0,0,82,70,1,0,0,0,83,13,1,0,0,0,84,85,7,1,0,0,85,15,
        1,0,0,0,86,87,7,2,0,0,87,17,1,0,0,0,88,89,7,3,0,0,89,19,1,0,0,0,
        8,30,34,39,42,51,62,77,82
    ]

class ExpressionParser ( Parser ):

    grammarFileName = "Expression.g4"

    atn = ATNDeserializer().deserialize(serializedATN())

    decisionsToDFA = [ DFA(ds, i) for i, ds in enumerate(atn.decisionToState) ]

    sharedContextCache = PredictionContextCache()

    literalNames = [ "<INVALID>", "'sum'", "'in'", "'=='", "'<='", "'>='", 
                     "'>'", "'<'", "'='", "'+'", "'-'", "'*'", "'('", "')'", 
                     "'['", "']'", "','", "'.'" ]

    symbolicNames = [ "<INVALID>", "SUM", "IN", "EQ", "LE", "GE", "GT", 
                      "LT", "ASSIGN", "PLUS", "MINUS", "STAR", "LPAR", "RPAR", 
                      "LSQB", "RSQB", "COMMA", "DOT", "NUMBER", "WORD", 
                      "STRING", "OPEN_STRING", "WS", "UNREADABLE" ]

    RULE_constraint = 0
    RULE_expression = 1
    RULE_term = 2
    RULE_quantity = 3
    RULE_reference = 4
    RULE_filters = 5
    RULE_filter = 6
    RULE_name = 7
    RULE_value = 8
    RULE_sense = 9

    ruleNames =  [ "constraint", "expression", "term", "quantity", "reference", 
                   "filters", "filter", "name", "value", "sense" ]

    EOF = Token.EOF
    SUM=1
    IN=2
    EQ=3
    LE=4
    GE=5
    GT=6
    LT=7
    ASSIGN=8
    PLUS=9
    MINUS=10
    STAR=11
    LPAR=12
    RPAR=13
    LSQB=14
    RSQB=15
    COMMA=16
    DOT=17
    NUMBER=18
    WORD=19
    STRING=20
    OPEN_STRING=21
    WS=22
    UNREADABLE=23

    def __init__(self, input:TokenStream, output:TextIO = sys.stdout):
        super().__init__(input, output)
        self.checkVersion("4.13.2")
        self._interp = ParserATNSimulator(self, self.atn, self.decisionsToDFA, self.sharedContextCache)
        self._predicates = None




    class ConstraintContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def expression(self, i:int=None):
            if i is None:
                return self.getTypedRuleContexts(ExpressionParser.ExpressionContext)
            else:
                return self.getTypedRuleContext(ExpressionParser.ExpressionContext,i)


        def sense(self):
            return self.getTypedRuleContext(ExpressionParser.SenseContext,0)


        def EOF(self):
            return self.getToken(ExpressionParser.EOF, 0)

        def getRuleIndex(self):
            return ExpressionParser.RULE_constraint




    def constraint(self):

        localctx = ExpressionParser.ConstraintContext(self, self._ctx, self.state)
        self.enterRule(localctx, 0, self.RULE_constraint)
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 20
            self.expression()
            self.state = 21
            self.sense()
            self.state = 22
            self.expression()
            self.state = 23
            self.match(ExpressionParser.EOF)
        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class ExpressionContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def term(self, i:int=None):
            if i is None:
                return self.getTypedRuleContexts(ExpressionParser.TermContext)
            else:
                return self.getTypedRuleContext(ExpressionParser.TermContext,i)


        def PLUS(self, i:int=None):
            if i is None:
                return self.getTokens(ExpressionParser.PLUS)
            else:
                return self.getToken(ExpressionParser.PLUS, i)

        def MINUS(self, i:int=None):
            if i is None:
                return self.getTokens(ExpressionParser.MINUS)
            else:
                return self.getToken(ExpressionParser.MINUS, i)

        def getRuleIndex(self):
            return ExpressionParser.RULE_expression




    def expression(self):

        localctx = ExpressionParser.ExpressionContext(self, self._ctx, self.state)
        self.enterRule(localctx, 2, self.RULE_expression)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 25
            self.term()
            self.state = 30
            self._errHandler.sync(self)
            _la = self._input.LA(1)
            while _la==9 or _la==10:
                self.state = 26
                _la = self._input.LA(1)
                if not(_la==9 or _la==10):
                    self._errHandler.recoverInline(self)
                else:
                    self._errHandler.reportMatch(self)
                    self.consume()
                self.state = 27
                self.term()
                self.state = 32
                self._errHandler.sync(self)
                _la = self._input.LA(1)

        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class TermContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def NUMBER(self):
            return self.getToken(ExpressionParser.NUMBER, 0)

        def quantity(self):
            return self.getTypedRuleContext(ExpressionParser.QuantityContext,0)


        def MINUS(self):
            return self.getToken(ExpressionParser.MINUS, 0)

        def STAR(self):
            return self.getToken(ExpressionParser.STAR, 0)

        def getRuleIndex(self):
            return ExpressionParser.RULE_term




    def term(self):

        localctx = ExpressionParser.TermContext(self, self._ctx, self.state)
        self.enterRule(localctx, 4, self.RULE_term)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 34
            self._errHandler.sync(self)
            _la = self._input.LA(1)
            if _la==10:
                self.state = 33
                self.match(ExpressionParser.MINUS)


            self.state = 42
            self._errHandler.sync(self)
            token = self._input.LA(1)
            if token in [18]:
                self.state = 36
                self.match(ExpressionParser.NUMBER)
                self.state = 39
                self._errHandler.sync(self)
                _la = self._input.LA(1)
                if _la==11:
                    self.state = 37
                    self.match(ExpressionParser.STAR)
                    self.state = 38
                    self.quantity()


                pass
            elif token in [1]:
                self.state = 41
                self.quantity()
                pass
            else:
                raise NoViableAltException(self)

        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class QuantityContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def SUM(self):
            return self.getToken(ExpressionParser.SUM, 0)

        def LPAR(self):
            return self.getToken(ExpressionParser.LPAR, 0)

        def reference(self):
            return self.getTypedRuleContext(ExpressionParser.ReferenceContext,0)


        def RPAR(self):
            return self.getToken(ExpressionParser.RPAR, 0)

        def getRuleIndex(self):
            return ExpressionParser.RULE_quantity




    def quantity(self):

        localctx = ExpressionParser.QuantityContext(self, self._ctx, self.state)
        self.enterRule(localctx, 6, self.RULE_quantity)
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 44
            self.match(ExpressionParser.SUM)
            self.state = 45
            self.match(ExpressionParser.LPAR)
            self.state = 46
            self.reference()
            self.state = 47
            self.match(ExpressionParser.RPAR)
        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class ReferenceContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def name(self, i:int=None):
            if i is None:
                return self.getTypedRuleContexts(ExpressionParser.NameContext)
            else:
                return self.getTypedRuleContext(ExpressionParser.NameContext,i)


        def DOT(self):
            return self.getToken(ExpressionParser.DOT, 0)

        def filters(self):
            return self.getTypedRuleContext(ExpressionParser.FiltersContext,0)


        def getRuleIndex(self):
            return ExpressionParser.RULE_reference




    def reference(self):

        localctx = ExpressionParser.ReferenceContext(self, self._ctx, self.state)
        self.enterRule(localctx, 8, self.RULE_reference)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 49
            self.name()
            self.state = 51
            self._errHandler.sync(self)
            _la = self._input.LA(1)
            if _la==14:
                self.state = 50
                self.filters()


            self.state = 53
            self.match(ExpressionParser.DOT)
            self.state = 54
            self.name()
        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class FiltersContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def LSQB(self):
            return self.getToken(ExpressionParser.LSQB, 0)

        def filter_(self, i:int=None):
            if i is None:
                return self.getTypedRuleContexts(ExpressionParser.FilterContext)
            else:
                return self.getTypedRuleContext(ExpressionParser.FilterContext,i)


        def RSQB(self):
            return self.getToken(ExpressionParser.RSQB, 0)

        def COMMA(self, i:int=None):
            if i is None:
                return self.getTokens(ExpressionParser.COMMA)
            else:
                return self.getToken(ExpressionParser.COMMA, i)

        def getRuleIndex(self):
            return ExpressionParser.RULE_filters




    def filters(self):

        localctx = ExpressionParser.FiltersContext(self, self._ctx, self.state)
        self.enterRule(localctx, 10, self.RULE_filters)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 56
            self.match(ExpressionParser.LSQB)
            self.state = 57
            self.filter_()
            self.state = 62
            self._errHandler.sync(self)
            _la = self._input.LA(1)
            while _la==16:
                self.state = 58
                self.match(ExpressionParser.COMMA)
                self.state = 59
                self.filter_()
                self.state = 64
                self._errHandler.sync(self)
                _la = self._input.LA(1)

            self.state = 65
            self.match(ExpressionParser.RSQB)
        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class FilterContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def name(self):
            return self.getTypedRuleContext(ExpressionParser.NameContext,0)


        def ASSIGN(self):
            return self.getToken(ExpressionParser.ASSIGN, 0)

        def value(self, i:int=None):
            if i is None:
                return self.getTypedRuleContexts(ExpressionParser.ValueContext)
            else:
                return self.getTypedRuleContext(ExpressionParser.ValueContext,i)


        def IN(self):
            return self.getToken(ExpressionParser.IN, 0)

        def LPAR(self):
            return self.getToken(ExpressionParser.LPAR, 0)

        def RPAR(self):
            return self.getToken(ExpressionParser.RPAR, 0)

        def COMMA(self, i:int=None):
            if i is None:
                return self.getTokens(ExpressionParser.COMMA)
            else:
                return self.getToken(ExpressionParser.COMMA, i)

        def getRuleIndex(self):
            return ExpressionParser.RULE_filter




    def filter_(self):

        localctx = ExpressionParser.FilterContext(self, self._ctx, self.state)
        self.enterRule(localctx, 12, self.RULE_filter)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 67
            self.name()
            self.state = 82
            self._errHandler.sync(self)
            token = self._input.LA(1)
            if token in [8]:
                self.state = 68
                self.match(ExpressionParser.ASSIGN)
                self.state = 69
                self.value()
                pass
            elif token in [2]:
                self.state = 70
                self.match(ExpressionParser.IN)
                self.state = 71
                self.match(ExpressionParser.LPAR)
                self.state = 72
                self.value()
                self.state = 77
                self._errHandler.sync(self)
                _la = self._input.LA(1)
                while _la==16:
                    self.state = 73
                    self.match(ExpressionParser.COMMA)
                    self.state = 74
                    self.value()
                    self.state = 79
                    self._errHandler.sync(self)
                    _la = self._input.LA(1)

                self.state = 80
                self.match(ExpressionParser.RPAR)
                pass
            else:
                raise NoViableAltException(self)

        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class NameContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def WORD(self):
            return self.getToken(ExpressionParser.WORD, 0)

        def SUM(self):
            return self.getToken(ExpressionParser.SUM, 0)

        def IN(self):
            return self.getToken(ExpressionParser.IN, 0)

        def getRuleIndex(self):
            return ExpressionParser.RULE_name




    def name(self):

        localctx = ExpressionParser.NameContext(self, self._ctx, self.state)
        self.enterRule(localctx, 14, self.RULE_name)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 84
            _la = self._input.LA(1)
            if not((((_la) & ~0x3f) == 0 and ((1 << _la) & 524294) != 0)):
                self._errHandler.recoverInline(self)
            else:
                self._errHandler.reportMatch(self)
                self.consume()
        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class ValueContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def STRING(self):
            return self.getToken(ExpressionParser.STRING, 0)

        def WORD(self):
            return self.getToken(ExpressionParser.WORD, 0)

        def NUMBER(self):
            return self.getToken(ExpressionParser.NUMBER, 0)

        def SUM(self):
            return self.getToken(ExpressionParser.SUM, 0)

        def IN(self):
            return self.getToken(ExpressionParser.IN, 0)

        def getRuleIndex(self):
            return ExpressionParser.RULE_value




    def value(self):

        localctx = ExpressionParser.ValueContext(self, self._ctx, self.state)
        self.enterRule(localctx, 16, self.RULE_value)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 86
            _la = self._input.LA(1)
            if not((((_la) & ~0x3f) == 0 and ((1 << _la) & 1835014) != 0)):
                self._errHandler.recoverInline(self)
            else:
                self._errHandler.reportMatch(self)
                self.consume()
        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class SenseContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def EQ(self):
            return self.getToken(ExpressionParser.EQ, 0)

        def LE(self):
            return self.getToken(ExpressionParser.LE, 0)

        def GE(self):
            return self.getToken(ExpressionParser.GE, 0)

        def GT(self):
            return self.getToken(ExpressionParser.GT, 0)

        def LT(self):
            return self.getToken(ExpressionParser.LT, 0)

        def ASSIGN(self):
            return self.getToken(ExpressionParser.ASSIGN, 0)

        def getRuleIndex(self):
            return ExpressionParser.RULE_sense




    def sense(self):

        localctx = ExpressionParser.SenseContext(self, self._ctx, self.state)
        self.enterRule(localctx, 18, self.RULE_sense)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 88
            _la = self._input.LA(1)
            if not((((_la) & ~0x3f) == 0 and ((1 << _la) & 504) != 0)):
                self._errHandler.recoverInline(self)
            else:
                self._errHandler.reportMatch(self)
                self.consume()
        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx





